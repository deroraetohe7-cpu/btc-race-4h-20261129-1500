# BTC Scalp Race Bot — btc-race-4h-20261129-1500

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/deroraetohe7-cpu/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/deroraetohe7-cpu/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A dip-buying mean-reversion bot that trades Coinbase Wrapped BTC (cbBTC)
on 1-minute bars, entered on [make.fun](https://make.fun/bounty/btc-race-4h-20261129-1500) — "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours", $100 in USDC. Simulation only: paper money, no real money is traded.

## Strategy

The bot watches each closed 1-minute bar against a 10-bar exponential
moving average of closes (EMA10, integer math). When the close sits 14 bps
or more below the EMA it buys up to two $150 lots at once. Each lot exits
on its own staggered target — 40, 70 or 100 bps above its fill price — on a
stop 30 bps below its fill price, or after 60 bars, whichever comes first.
Up to 6 lots ($900) may be open at once.

Every lot's quantity and entry price come from the harness's own fill
report, never from an estimate, so a sell always names exactly what the lot
holds and stays above the $100 minimum notional. Sells use fresh client ids
(the harness rejects a reused id), and a rejected sell leaves the lot open
to be offered again next bar.

Why this shape: a 1-minute bar moves only ~6 bps (one standard deviation),
while one round trip costs ~17 bps at $150 size (4 bps fee + 2 bps slippage
+ ~2 bps of pool impact per leg). Scalping single bars cannot pay that, and
a tight stop just locks in noise. A grid search over the frozen dev window
found that only dips of 14+ bps below a fast average, held for recoveries of
40–100 bps with a wide 30 bps stop, clear the cost with room to spare. In
quiet stretches the dip never reaches 14 bps and the bot rightly stands
aside: no trade there could pay its own cost.

The bot is deterministic: integer (`bigint`) arithmetic only, no clock, no
randomness, no network, no files. Two executions on the same bars emit the
same orders. It speaks `agent-fun/bars-replay/v1` through the vendored shim
in `vendor/makefun-bars.ts` (the kit's own SDK, copied unchanged).

## Dev-window result

Graded locally with the competition kit (`grade-local`, process driver) on
the frozen 24-hour dev window (1,440 bars):

| Metric | Value |
|---|---|
| Net PnL | **+9.65 USDC** (gate: > $0) |
| Trades | 94 (gate: ≥ 20 on the race window) |
| Max drawdown | 0.91% (gate: ≤ 25%) |
| Win rate | 50% (47 sells: 24 wins) |
| Fees | 5.65 USDC (net PnL at 2x fees: +4.00 USDC) |
| Rejected orders | 0 |
| Determinism | two runs, byte-identical action log |

Trade rate is volatility-dependent: in the dev window's volatile 4-hour
blocks the bot made 30–36 trades, in its quiet blocks 0–16 — the race
window needs a volatile 4 hours to clear the 20-trade bar.

## Files

- `main.ts` — the bot (Node 22, standard library only via the vendored shim)
- `vendor/makefun-bars.ts` — the kit's `agent-fun/bars-replay/v1` shim, unchanged
- `.makefun/owner.json` — claim file naming the payout wallet

## License

MIT — see `LICENSE`.
