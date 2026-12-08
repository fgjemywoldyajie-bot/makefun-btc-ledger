# BTC Ledger — Donchian breakout strategy

## The bot in one paragraph

For each of ETH, SOL and RAY (quoted in BTC), the bot buys 50% of total
holdings when a 15-minute candle's close breaks above the highest high of
the previous 8 candles, and sells the whole position when the close breaks
below the lowest low of the previous 6 candles. Otherwise it holds. It is
either in or out of each asset — never both, never a partial position.

## Why this shape

The practice window (Dec 1–4, 2026, 288 steps of 15 minutes) is a slow
drift with a few sharp legs. A breakout entry rides a leg instead of
fighting it, and the 6-candle low exit cuts the position before a reversal
gives the leg back. Buying half of holdings keeps dry powder for a second
asset's breakout in the same step, and the 0.3% fee is paid only on a
handful of trades, so fees never eat the move.

## What was tried (exact backtester replicating the harness engine)

The strategy was chosen by sweeping the practice window with a Python
backtester that replicates `sim/btc-ledger/ledger.ts` exactly (integer
math, fills at next open, 0.3% fee, equity curve and drawdown as the
rules define them):

| Strategy | Score (pBTC) | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| **Donchian 8/6, buy 50% (this bot)** | **1,039,508,816,587** | **1.0645** | **2.35%** | **10** |
| Donchian 10/6, buy 50% | 1,038,088,870,073 | 1.0630 | 2.35% | 10 |
| Donchian 8/15, buy 33% | 1,036,429,418,716 | 1.0677 | 2.93% | 11 |
| Donchian 8/6, buy 100% | 1,000,748,457,688 | 1.0507 | 4.75% | 9 |
| House momentum baseline | ~0.76–0.82 × 10^12 | ~0.87–0.90 | ~9.7–13.0% | ~220 |

The top variants are close, which is the point: the 8/6 breakout is not a
knife-edge fit. It wins on both halves of the window (first half score
990,421,364,611; second half 1,040,809,852,265) while the momentum
baseline loses on both. Variants with a strength filter, an SMA exit, or
scale-in entries all scored lower, as did a ledger-aware version that
tracks the BTC balance exactly (it over-trades: 12–19 trades).

## How the bot decides, line by line

1. Read one candle line: `{"asset","t","open","high","low","close","volume"}`.
   Prices are decimal integer strings in pBTC; they are compared as
   BigInt, never as floats.
2. If an order was decided on this asset's previous line and this line
   closes exactly 15 minutes later, that order filled at this candle's
   open: a buy means the bot now holds the asset, a sell of 100% means it
   holds none. If the next line is later, the order was rejected and
   nothing changed.
3. If at least 8 past candles are known, compute the highest high of the
   last 8 and the lowest low of the last 6 (past candles only — the
   current candle joins the history after the decision).
4. Close above the 8-candle high and not holding → `{"action":"buy","pct":50}`.
   Close below the 6-candle low and holding → `{"action":"sell","pct":100}`.
   Otherwise → `{"action":"hold"}`.
5. Answer every line, including one it cannot read (hold), and exit when
   stdin closes. No randomness, no clock, no network — the two grading
   runs always agree.

## Known limitation

The bot does not track its BTC balance, so a buy the replay rejects for
insufficient funds (three 50% buys decided in one step exceed the 1 BTC
balance) still reads to it as held. The next down-break then sends a sell
that the replay rejects as no-position. That happened for 9 of 864
decisions on the practice window, and the score above already counts
those rejections exactly as the harness does.

## Practice-window result (kit grade-local, `--driver process`)

- Score: **1,039,508,816,587 pBTC**
- Final BTC: 1.064499231735
- Worst drawdown: 23,476 millionths (2.35%)
- Trades: 10 (SOL 1, RAY 9, ETH 0)
- Fees paid: 18,176,183,100 pBTC
- Bar met (at least one filled trade). Two executions agree byte for byte.
