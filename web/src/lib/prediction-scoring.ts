/**
 * Pure scoring rules for FinTrack's 3-hour BTC predictions. No I/O, so it is unit-tested directly
 * (tests/prediction-scoring.test.ts) and mirrored line for line in data_pipeline/scoring.py.
 *
 * Two rules are reported side by side, both computed only from real 1-minute exchange prices:
 *
 * 1. Strict 3h rule (unchanged): compare the price at publication with the price exactly 3 h later.
 *    Moves inside the neutral band (+-1 % for the v3 model, +-0.5 % for older engines) count as NEUTRAL.
 *
 * 2. Directional rule (new, labelled in the UI): walk the 1-minute bars of the 3-hour window.
 *    - BULLISH / BEARISH call: HIT as soon as BTC moves DIRECTIONAL_THRESHOLD_PCT in the predicted
 *      direction, MISS as soon as it moves that much the opposite way, whichever happens first.
 *      If neither happens within 3 h the call is FLAT (no clear move), which is neither a hit nor a miss.
 *    - NEUTRAL call: MISS as soon as BTC leaves the neutral band, HIT if it stays inside for the full 3 h.
 */

export type Bar = { t: number; open: number; high: number; low: number; close: number }; // t = epoch minute
export type Direction = 'BULLISH' | 'NEUTRAL' | 'BEARISH';
export type DirectionalOutcome = 'HIT' | 'MISS' | 'FLAT';

export const WINDOW_MINUTES = 180;
export const DEFAULT_DIRECTIONAL_THRESHOLD_PCT = 0.3;
export const V3_ENGINE = 'xgboost_v3_revised_dataset';

export function neutralBandPct(engine?: string | null): number {
  return engine === V3_ENGINE ? 1.0 : 0.5;
}

export function directionalThresholdPct(): number {
  const raw = Number(process.env.DIRECTIONAL_THRESHOLD_PCT);
  return Number.isFinite(raw) && raw > 0 && raw < 5 ? raw : DEFAULT_DIRECTIONAL_THRESHOLD_PCT;
}

export function strictOutcome(p0: number, p3: number, bandPct: number) {
  const ret = Math.round(((p3 - p0) / p0) * 100 * 10000) / 10000;
  const actual: Direction = ret > bandPct ? 'BULLISH' : ret < -bandPct ? 'BEARISH' : 'NEUTRAL';
  return { returnPct: ret, actual };
}

export type DirectionalResult = {
  outcome: DirectionalOutcome | null; // null = window still open and nothing decided yet
  minutes: number | null; // minutes after publication when it was decided
  maxUpPct: number;
  maxDownPct: number;
};

/**
 * @param bars 1-minute bars starting at the publication minute (any order, gaps allowed)
 * @param startMin publication time in epoch minutes
 * @param windowComplete true once 3 h of bars are available (so an undecided call becomes FLAT / neutral HIT)
 */
export function directionalOutcome(
  predicted: string | null | undefined,
  p0: number,
  bars: Bar[],
  startMin: number,
  opts: { thresholdPct: number; neutralBandPct: number; windowComplete: boolean }
): DirectionalResult {
  const dir = String(predicted || '').toUpperCase() as Direction;
  const inWindow = bars
    .filter((b) => b.t >= startMin && b.t < startMin + WINDOW_MINUTES)
    .sort((a, b) => a.t - b.t);
  let maxUp = 0;
  let maxDown = 0;
  const pct = (p: number) => ((p - p0) / p0) * 100;
  const r = (v: number) => Math.round(v * 10000) / 10000;
  for (const b of inWindow) {
    const up = pct(b.high);
    const down = pct(b.low);
    maxUp = Math.max(maxUp, up);
    maxDown = Math.min(maxDown, down);
    const minutes = b.t - startMin;
    if (dir === 'NEUTRAL') {
      if (up > opts.neutralBandPct || down < -opts.neutralBandPct) return done('MISS', minutes);
      continue;
    }
    if (dir !== 'BULLISH' && dir !== 'BEARISH') continue;
    const withMove = dir === 'BULLISH' ? up >= opts.thresholdPct : down <= -opts.thresholdPct;
    const against = dir === 'BULLISH' ? down <= -opts.thresholdPct : up >= opts.thresholdPct;
    if (withMove && against) {
      // both levels inside one minute: the bar's close decides which side it ended on
      const closeMove = pct(b.close);
      const ok = dir === 'BULLISH' ? closeMove >= 0 : closeMove <= 0;
      return done(ok ? 'HIT' : 'MISS', minutes);
    }
    if (withMove) return done('HIT', minutes);
    if (against) return done('MISS', minutes);
  }
  if (!opts.windowComplete) return { outcome: null, minutes: null, maxUpPct: r(maxUp), maxDownPct: r(maxDown) };
  if (dir === 'NEUTRAL') return { outcome: 'HIT', minutes: WINDOW_MINUTES, maxUpPct: r(maxUp), maxDownPct: r(maxDown) };
  if (dir === 'BULLISH' || dir === 'BEARISH') return { outcome: 'FLAT', minutes: WINDOW_MINUTES, maxUpPct: r(maxUp), maxDownPct: r(maxDown) };
  return { outcome: null, minutes: null, maxUpPct: r(maxUp), maxDownPct: r(maxDown) };

  function done(outcome: DirectionalOutcome, minutes: number): DirectionalResult {
    return { outcome, minutes, maxUpPct: r(maxUp), maxDownPct: r(maxDown) };
  }
}

export const DIRECTIONAL_RULE_TEXT = (thresholdPct: number) =>
  `Directional rule: a Bullish/Bearish call is a Hit as soon as BTC moves ${thresholdPct}% in the predicted direction within 3 hours, ` +
  `and a Miss if it moves ${thresholdPct}% the opposite way first. If neither happens it is Flat (not counted as a hit). ` +
  `A Neutral call is a Hit only if BTC stays inside its neutral band for the full 3 hours.`;
