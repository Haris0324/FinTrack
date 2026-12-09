import { test } from 'node:test';
import assert from 'node:assert/strict';
import { directionalOutcome, strictOutcome, neutralBandPct, type Bar } from '../src/lib/prediction-scoring.ts';

const P0 = 100_000;
const START = 1_000_000;
/** Build bars from a list of [minuteOffset, lowPct, highPct, closePct] relative to P0. */
const bars = (rows: Array<[number, number, number, number]>): Bar[] =>
  rows.map(([m, lo, hi, cl]) => ({ t: START + m, open: P0, low: P0 * (1 + lo / 100), high: P0 * (1 + hi / 100), close: P0 * (1 + cl / 100) }));
const opts = { thresholdPct: 0.3, neutralBandPct: 1, windowComplete: true };

test('bullish call hits as soon as price rises past the threshold', () => {
  const r = directionalOutcome('BULLISH', P0, bars([[0, -0.1, 0.1, 0], [20, -0.2, 0.35, 0.3], [40, -2, 0, -1.5]]), START, opts);
  assert.equal(r.outcome, 'HIT');
  assert.equal(r.minutes, 20);
});

test('bullish call misses when price falls past the threshold first', () => {
  const r = directionalOutcome('BULLISH', P0, bars([[5, -0.31, 0.1, -0.2], [30, 0, 2, 1.8]]), START, opts);
  assert.equal(r.outcome, 'MISS');
  assert.equal(r.minutes, 5);
});

test('bearish call is mirrored', () => {
  assert.equal(directionalOutcome('BEARISH', P0, bars([[3, -0.4, 0.1, -0.3]]), START, opts).outcome, 'HIT');
  assert.equal(directionalOutcome('BEARISH', P0, bars([[3, -0.1, 0.4, 0.3]]), START, opts).outcome, 'MISS');
});

test('no clear move in 3 hours is FLAT, never a hit', () => {
  const r = directionalOutcome('BULLISH', P0, bars([[0, -0.1, 0.1, 0], [179, -0.2, 0.2, 0.1]]), START, opts);
  assert.equal(r.outcome, 'FLAT');
});

test('undecided while the window is still open returns null (pending)', () => {
  const r = directionalOutcome('BULLISH', P0, bars([[0, -0.1, 0.1, 0]]), START, { ...opts, windowComplete: false });
  assert.equal(r.outcome, null);
});

test('both levels touched in one minute: the close decides', () => {
  assert.equal(directionalOutcome('BULLISH', P0, bars([[7, -0.5, 0.5, 0.2]]), START, opts).outcome, 'HIT');
  assert.equal(directionalOutcome('BULLISH', P0, bars([[7, -0.5, 0.5, -0.2]]), START, opts).outcome, 'MISS');
});

test('bars outside the 3-hour window are ignored', () => {
  const r = directionalOutcome('BULLISH', P0, bars([[-10, 0, 5, 5], [180, 0, 5, 5]]), START, opts);
  assert.equal(r.outcome, 'FLAT');
});

test('neutral call: hit only if price stays inside the band for 3 hours', () => {
  assert.equal(directionalOutcome('NEUTRAL', P0, bars([[0, -0.9, 0.9, 0]]), START, opts).outcome, 'HIT');
  const miss = directionalOutcome('NEUTRAL', P0, bars([[50, -0.2, 1.2, 1.1]]), START, opts);
  assert.equal(miss.outcome, 'MISS');
  assert.equal(miss.minutes, 50);
});

test('strict 3h rule and bands are unchanged', () => {
  assert.deepEqual(strictOutcome(100, 101.5, 1), { returnPct: 1.5, actual: 'BULLISH' });
  assert.deepEqual(strictOutcome(100, 99.5, 1), { returnPct: -0.5, actual: 'NEUTRAL' });
  assert.deepEqual(strictOutcome(100, 99.4, 0.5), { returnPct: -0.6, actual: 'BEARISH' });
  assert.equal(neutralBandPct('xgboost_v3_revised_dataset'), 1);
  assert.equal(neutralBandPct('old'), 0.5);
});
