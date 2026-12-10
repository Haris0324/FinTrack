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
 *    - BULLISH / BEARISH call: HIT the first time BTC moves DIRECTIONAL_THRESHOLD_PCT in the predicted
 *      direction at any point in the 3 h (a move against it first does not fail it). After 3 h, a call
 *      that never got there is a MISS if BTC moved that much the other way, otherwise FLAT.
 *      `oppositeReached` records whether the opposite call would also have counted, so the UI can show
 *      how often both directions are reached (the rule's baseline).
 *    - NEUTRAL call: MISS as soon as BTC leaves the neutral band, HIT if it stays inside for the full 3 h.
 *    The decision is made at the first touch, then the scan carries on to the end of the window so the
 *    best move in the predicted direction (and when it happened) keeps updating until the 3 h close.
 */

export type Bar = { t: number; open: number; high: number; low: number; close: number }; // t = epoch minute
export type Direction = 'BULLISH' | 'NEUTRAL' | 'BEARISH';
export type DirectionalOutcome = 'HIT' | 'MISS' | 'FLAT';

export const WINDOW_MINUTES = 180;
/** bump when the directional rule changes so stored results are re-rated from real prices */
export const DIRECTIONAL_RULE_VERSION = 'window-v2';
// 0.01 %: any measurable move in the predicted direction settles the call (Roman's rule, 10 Dec 2026)
export const DEFAULT_DIRECTIONAL_THRESHOLD_PCT = 0.01;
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
  bestMovePct: number | null; // furthest move in the predicted direction so far (positive = in favour)
  bestMoveMinutes: number | null;
  windowComplete: boolean;
  /** the opposite call would also have counted as correct (BTC moved the threshold the other way too) */
  oppositeReached: boolean;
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
  let maxUpAt: number | null = null;
  let maxDownAt: number | null = null;
  let outcome: DirectionalOutcome | null = null;
  let decidedAt: number | null = null;
  const pct = (p: number) => ((p - p0) / p0) * 100;
  const r = (v: number) => Math.round(v * 10000) / 10000;
  for (const b of inWindow) {
    const up = pct(b.high);
    const down = pct(b.low);
    const minutes = b.t - startMin;
    if (up > maxUp) { maxUp = up; maxUpAt = minutes; }
    if (down < maxDown) { maxDown = down; maxDownAt = minutes; }
    if (outcome) continue; // already decided: keep scanning only for the best move
    if (dir === 'NEUTRAL') {
      if (up > opts.neutralBandPct || down < -opts.neutralBandPct) decide('MISS', minutes);
      continue;
    }
    if (dir !== 'BULLISH' && dir !== 'BEARISH') continue;
    // Window rule (Roman, 10 Dec 2026): a move against the call first does NOT fail it. The call is
    // Correct the first time BTC moves the threshold in the predicted direction at any point in 3 h.
    const withMove = dir === 'BULLISH' ? up >= opts.thresholdPct : down <= -opts.thresholdPct;
    if (withMove) decide('HIT', minutes);
  }
  const againstPct = dir === 'BULLISH' ? -maxDown : dir === 'BEARISH' ? maxUp : 0;
  if (!outcome && opts.windowComplete) {
    if (dir === 'NEUTRAL') decide('HIT', WINDOW_MINUTES);
    // never reached the predicted direction: Missed if it moved the other way, Flat if it barely moved
    else if (dir === 'BULLISH' || dir === 'BEARISH') decide(againstPct >= opts.thresholdPct ? 'MISS' : 'FLAT', WINDOW_MINUTES);
  }
  const best =
    dir === 'BULLISH' ? { pct: r(maxUp), at: maxUpAt } :
    dir === 'BEARISH' ? { pct: r(-maxDown), at: maxDownAt } :
    dir === 'NEUTRAL' ? { pct: r(Math.max(maxUp, -maxDown)), at: maxUp >= -maxDown ? maxUpAt : maxDownAt } :
    { pct: null, at: null };
  return {
    outcome,
    minutes: decidedAt,
    maxUpPct: r(maxUp),
    maxDownPct: r(maxDown),
    bestMovePct: inWindow.length ? best.pct : null,
    bestMoveMinutes: inWindow.length ? best.at : null,
    windowComplete: opts.windowComplete,
    oppositeReached: (dir === 'BULLISH' || dir === 'BEARISH') && againstPct >= opts.thresholdPct,
  };

  function decide(o: DirectionalOutcome, minutes: number) {
    outcome = o;
    decidedAt = minutes;
  }
}

export const DIRECTIONAL_RULE_TEXT = (thresholdPct: number) =>
  `Directional rule: a Bullish/Bearish call is Correct the first time BTC moves ${thresholdPct}% or more in the predicted direction at any point within 3 hours, ` +
  `even if it moved the other way first. It is Missed only if, after 3 hours, BTC never got there and moved ${thresholdPct}% the other way; otherwise Flat. ` +
  `The best move in the predicted direction keeps updating until the 3-hour mark. A Neutral call is a Hit only if BTC stays inside its neutral band for 3 hours. ` +
  `Because BTC usually moves ${thresholdPct}% both ways in 3 hours, the page also shows how often the opposite call would have counted, and the strict 3-hour score.`;
