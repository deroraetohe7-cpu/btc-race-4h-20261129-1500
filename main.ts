// BTC scalp bot for make.fun btc-race-4h-20261129-1500.
//
// Strategy: dip-buying mean reversion on 1-minute cbBTC bars, in $150 lots.
//   - The bot watches the close against a 10-bar exponential moving average
//     (EMA10). When the close sits DIP_BPS below the EMA it buys up to two
//     $150 lots at once.
//   - Each lot exits on its own target (staggered 40 / 70 / 100 bps above
//     its fill price), on a stop below -STOP_BPS, or after HOLD_BARS bars.
//   - Up to MAX_LOTS lots may be open at once, so entries stagger across a
//     dip instead of stacking on a single bar.
//   - Every lot's quantity and entry price come from the harness's own fill
//     report, never from an estimate, so a sell always names exactly what
//     the lot holds and stays above the $100 minimum notional.
//
// Why this shape: a 1-minute bar moves only ~6 bps (one standard
// deviation), while one round trip costs ~17 bps at $150 size (4 bps fee +
// 2 bps slippage + ~2 bps of pool impact on each leg). Scalping single bars
// cannot pay that, and a tight stop just locks in noise: the search over
// the frozen dev window (see README) found that only dips of 14+ bps below
// a fast average, held for recoveries of 40-100 bps with a wide 30 bps
// stop, clear the cost with room to spare. In quiet stretches the dip
// never reaches 14 bps and the bot rightly stands aside: no trade there
// could pay its own cost.
//
// The bot is deterministic: integer (bigint) arithmetic only, no clock, no
// randomness, no network, no files. Two executions on the same bars emit
// the same orders. It speaks agent-fun/bars-replay/v1 through the vendored
// shim in vendor/makefun-bars.ts: one JSON line per batch on stdin (hello,
// then one batch per closed bar, then done) and one reply per batch on
// stdout, echoing the batch seq, carrying its buy/sell orders.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

// ---- tunables (all in basis points unless named) ---------------------------
// Chosen by a grid search over the frozen 24 h dev window: the plateau
// around these values earns about +$12 at ~94 trades with max drawdown
// under 1%, while neighbouring values earn less or trade far less.
const EMA_BARS = 10; // anchor average for the dip signal
const WARMUP_BARS = 25; // bars of history before the first trade
const DIP_BPS = 14n; // buy when close is this far below the EMA
const TARGETS_BPS = [40n, 70n, 100n]; // staggered take-profit per lot, cycled
const STOP_BPS = 30n; // sell a lot this far below its fill price
const HOLD_BARS = 60; // sell a lot after this many bars, whatever it did
const MAX_LOTS = 6; // most $150 lots open at once ($900 invested at most)
const BUYS_PER_BAR = 2; // lots bought on one dip signal, at most
const LOT_NOTIONAL = 150_000_000n; // $150 in quote units (USDC, 6 decimals)
const MAX_SLIPPAGE_BPS = 150; // widest fill-vs-close move accepted (1.5%)

// ---- state -----------------------------------------------------------------
const SYMBOL = 'CBBTC';
let ema: bigint | null = null; // EMA10 of closes, in price units (scale 5)
let nextLot = 1; // lot counter: drives client ids and target cycling

/** One open lot: what the harness's fill report says it holds. */
interface Lot {
  qty: bigint; // filled quantity, qty units (scale 8)
  entryPrice: bigint; // filled price, price units (scale 5)
  targetBps: bigint; // take-profit for this lot, in bps above entryPrice
  since: number; // batch seq the lot was bought on
  selling: boolean; // a sell is already decided on it, awaiting its fill
}
const lots = new Map<string, Lot>();

/** Change of `price` against `ref`, in whole basis points (truncated). */
function changeBps(price: bigint, ref: bigint): bigint {
  return ((price - ref) * 10_000n) / ref;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Reconcile lots with the fills this batch reports: a buy fill opens a
    // lot at exactly the quantity and price the harness filled; a rejected
    // buy drops its placeholder lot; a sell fill closes the lot it names,
    // while a rejected sell leaves the lot open (and clears its selling
    // flag) so it is offered again next bar. Fills are the only source of
    // lot truth: a lot is never deleted merely because its sell was sent.
    // Sell orders carry ids like s7 for lot lot7, so the lot id is derived
    // back from the fill's client id.
    for (const fill of batch.fills) {
      const lotId = fill.side === 'sell' ? `lot${fill.client_id.slice(1)}` : fill.client_id;
      const lot = lots.get(lotId);
      if (fill.side === 'buy') {
        if (fill.status === 'filled' && lot !== undefined) {
          lot.qty = BigInt(fill.qty);
          lot.entryPrice = BigInt(fill.price);
        } else if (fill.status === 'rejected') {
          lots.delete(fill.client_id);
        }
      } else if (fill.status === 'filled') {
        lots.delete(lotId);
      } else if (fill.status === 'rejected' && lot !== undefined) {
        lot.selling = false;
      }
    }

    const close = state.close(SYMBOL);
    if (close === null || state.warmingUp) return [];

    // Update the EMA10 of closes with integer math: ema += (close - ema) * 2 / 11.
    if (ema === null) {
      ema = close;
    } else {
      ema += ((close - ema) * 2n) / BigInt(EMA_BARS + 1);
    }

    const orders: OrderInput[] = [];
    const seq = batch.seq;

    // Exits first: every filled lot that hit its target, its stop, or its
    // hold, and is not already awaiting a sell fill. A lot with no fill yet
    // (qty 0) is left alone; a rejected buy drops it in the fill step above.
    // The sell names its own fresh client id: the harness rejects an order
    // whose client id an earlier order already used (duplicate_client_id),
    // so a sell must never reuse its buy's id. The id is derived from the
    // lot's number, so the fill report still maps back to the lot.
    for (const [id, lot] of [...lots]) {
      if (lot.qty === 0n || lot.selling) continue;
      const move = changeBps(close, lot.entryPrice);
      if (move >= lot.targetBps || move <= -STOP_BPS || seq - lot.since >= HOLD_BARS) {
        orders.push({ side: 'sell', symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `s${id.slice(3)}` });
        lot.selling = true;
      }
    }

    // Entry: up to BUYS_PER_BAR $150 lots when the close dips far enough
    // below the EMA, with history built, a free slot, and cash to pay for
    // each. Lots are registered now (pending their fills) so their targets
    // are fixed; the fill report next batch overwrites each lot's quantity
    // and entry price. Buying two lots on one signal, with different
    // targets, is what turns one dip into several trades.
    if (seq >= WARMUP_BARS && ema !== null && changeBps(close, ema) <= -DIP_BPS) {
      let bought = 0;
      while (
        bought < BUYS_PER_BAR &&
        lots.size < MAX_LOTS &&
        state.cash - BigInt(bought) * LOT_NOTIONAL >= LOT_NOTIONAL
      ) {
        const id = `lot${nextLot}`;
        const target = TARGETS_BPS[(nextLot - 1) % TARGETS_BPS.length]!;
        nextLot += 1;
        bought += 1;
        lots.set(id, { qty: 0n, entryPrice: close, targetBps: target, since: seq, selling: false });
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: LOT_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
      }
    }

    return orders;
  },
});
