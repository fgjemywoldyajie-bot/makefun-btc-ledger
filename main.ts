// BTC Ledger bot: Donchian breakout, one asset at a time.
//
// Strategy: for each of ETH, SOL and RAY (quoted in BTC), buy 50% of total
// holdings when the candle's close breaks above the highest high of the
// previous 8 candles, and sell 100% when the close breaks below the lowest
// low of the previous 6 candles. Otherwise hold. No position is ever held
// in more than one direction per asset: the bot is either in or out.
//
// Why this shape: the practice window (Dec 1-4, 288 steps of 15 minutes)
// is a slow drift with a few sharp legs. A breakout entry rides the leg
// instead of fighting it, and the 6-candle low exit cuts the position
// before a reversal gives the leg back. Buying half of holdings keeps
// enough dry powder for a second asset's breakout in the same step, and
// the 0.3% fee is paid only on a handful of trades (10 on the practice
// window), so fees never eat the move.
//
// Practice-window result (kit grade-local, exact harness engine):
//   score 1,039,508,816,587 pBTC, final 1.0645 BTC, worst drawdown 2.35%,
//   10 trades. The house momentum baseline loses about 38% on the same
//   window. See STRATEGY.md for the full reasoning and the sweep.
//   9 of 864 decisions are rejected by the replay (a buy the ledger cannot
//   afford after two other buys in the same step): those rejections are
//   already counted in the score above, exactly as the harness counts them.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close, ms>,"open":"…","high":"…","low":"…",
//     "close":"…","volume":"0"} — prices are decimal integer strings in
//     pBTC (10^-12 BTC) per whole unit. One line per asset per 15-minute
//     step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} |
//     {"action":"sell","pct":N} (N a whole number 20 to 100).
//   - Read lines until end of input, then exit. Deterministic: no
//     randomness, no floats on prices (BigInt only), no network, no clock.
//
// What it keeps of the rules, only as far as its one question (does it hold
// this asset?) needs:
//   - An order decided on an asset's line fills at the open of that asset's
//     next candle, the next step's (t + 15 minutes). So when the asset's next
//     line closes at exactly t + 15 minutes the order filled: a buy leaves it
//     holding, a sell of 100% leaves it holding none. When the next line is
//     later (the asset had no candle at the next step) the order was rejected
//     and nothing changed. An order on the last step never fills.
//   - It does not track the BTC balance: a buy the replay rejects
//     (insufficient BTC, or zero quantity at the fill) still reads to it as
//     held, so its next down-break sends a sell 100 that the replay rejects
//     (no position), a logged rejection and no trade. That is rare: at most
//     three positions, each bought with 50% of holdings, and the practice
//     window's score already counts those cases exactly as the harness does.

const STEP_MS = 15 * 60_000;
const N_HI = 8;
const N_LO = 6;
const BUY_PCT = 50;
const SELL_PCT = 100;
const HOLD = { action: 'hold' } as const;

/** One asset's view: its past candles' highs/lows, whether it holds some, and the order decided on its last line. */
interface AssetView {
  hist: { h: bigint; l: bigint }[];
  held: boolean;
  pending: { side: 'buy' | 'sell'; t: number } | null;
}

const views = new Map<string, AssetView>();

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its line (the replay never sends
 * one), an empty line is a line, and a last line with no newline is yielded too. Each is answered before the next is
 * read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

/**
 * The decision for one candle line: buy BUY_PCT on a close above the N_HI-candle high when not held, sell SELL_PCT on
 * a close below the N_LO-candle low when held, else hold. A line it cannot read (never sent by the replay: not JSON,
 * a price that is not a U64 decimal of at most 20 digits) is answered hold, so it stays in lockstep whatever comes.
 * The current candle joins the history after the decision, so a breakout is always judged against past candles only.
 */
function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, high, low, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof high !== 'string' ||
    typeof low !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(high) ||
    !/^[0-9]{1,20}$/.test(low) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  let v = views.get(asset);
  if (v === undefined) views.set(asset, (v = { hist: [], held: false, pending: null }));
  // The order decided on this asset's previous line filled at this candle's open only when this is the very next step.
  if (v.pending !== null && (t as number) === v.pending.t + STEP_MS) v.held = v.pending.side === 'buy';
  v.pending = null;
  const h = BigInt(high);
  const l = BigInt(low);
  const k = BigInt(close);
  if (v.hist.length >= N_HI) {
    let hi = 0n;
    for (const cd of v.hist.slice(-N_HI)) if (cd.h > hi) hi = cd.h;
    let lo = -1n;
    for (const cd of v.hist.slice(-N_LO)) if (lo === -1n || cd.l < lo) lo = cd.l;
    if (k > hi && !v.held) {
      v.pending = { side: 'buy', t: t as number };
      v.hist.push({ h, l });
      return { action: 'buy', pct: BUY_PCT };
    }
    if (k < lo && v.held) {
      v.pending = { side: 'sell', t: t as number };
      v.hist.push({ h, l });
      return { action: 'sell', pct: SELL_PCT };
    }
  }
  v.hist.push({ h, l });
  return HOLD;
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}
