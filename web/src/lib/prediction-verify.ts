/**
 * Verifies due predictions from the website itself, so results no longer stay "Pending" when the
 * Render pipeline is asleep. Uses only real 1-minute exchange prices (Binance data mirror, Binance,
 * Coinbase, Kraken). Writes the same fields the Python pipeline writes, plus the directional-rule fields.
 */
import type { Db } from 'mongodb';
import {
  type Bar,
  WINDOW_MINUTES,
  DIRECTIONAL_RULE_VERSION,
  directionalOutcome,
  directionalThresholdPct,
  neutralBandPct,
  strictOutcome,
} from './prediction-scoring';

const TIMEOUT = 6000;

async function getJson(url: string): Promise<any | null> {
  try {
    const r = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT) });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

async function binanceBars(startMin: number, limit: number): Promise<Bar[] | null> {
  for (const base of ['https://data-api.binance.vision', 'https://api.binance.com']) {
    const d = await getJson(`${base}/api/v3/klines?symbol=BTCUSDT&interval=1m&startTime=${startMin * 60000}&limit=${Math.min(limit, 1000)}`);
    if (Array.isArray(d) && d.length)
      return d.map((k: any[]) => ({ t: Math.floor(Number(k[0]) / 60000), open: +k[1], high: +k[2], low: +k[3], close: +k[4] }));
  }
  return null;
}

async function coinbaseBars(startMin: number, limit: number): Promise<Bar[] | null> {
  const nowMin = Math.floor(Date.now() / 60000);
  const end = Math.min(startMin + Math.min(limit, 300) - 1, nowMin - 1);
  if (end < startMin) return null;
  const iso = (m: number) => new Date(m * 60000).toISOString();
  const d = await getJson(`https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${iso(startMin)}&end=${iso(end)}`);
  if (!Array.isArray(d) || !d.length) return null;
  return d
    .map((c: number[]) => ({ t: Math.floor(c[0] / 60), low: +c[1], high: +c[2], open: +c[3], close: +c[4] }))
    .filter((b) => b.t >= startMin && b.t < nowMin)
    .sort((a, b) => a.t - b.t);
}

/** Closed 1-minute bars from `startMin` for `count` minutes, all from one exchange. */
export async function fetchBars(startMin: number, count: number): Promise<{ bars: Bar[]; source: string } | null> {
  const nowMin = Math.floor(Date.now() / 60000);
  const b = await binanceBars(startMin, count);
  if (b) return { bars: b.filter((x) => x.t < nowMin), source: 'binance' };
  // Coinbase serves 300 bars per call: two calls cover the 3-hour window
  const first = await coinbaseBars(startMin, 300);
  if (first) return { bars: first.slice(0, count), source: 'coinbase' };
  return null;
}

function asDate(v: any): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function confidenceOf(doc: any): number | null {
  const vals = Object.values(doc?.direction_probabilities || {}).filter((v): v is number => typeof v === 'number');
  if (vals.length) {
    const top = Math.max(...vals);
    return Math.round(top <= 1 ? top * 100 : top);
  }
  return typeof doc?.score === 'number' ? Math.round(doc.score <= 1 ? doc.score * 100 : doc.score) : null;
}

/**
 * Settle predictions that are due:
 *  - directional rule: as soon as the threshold is touched (can be before 3 h)
 *  - strict rule + track record: once the full 3-hour window has closed
 * Bounded by `limit` and `budgetMs` so it is safe to call from a page request.
 */
export async function verifyDuePredictions(db: Db, { limit = 12, budgetMs = 8000 } = {}) {
  const started = Date.now();
  const now = Date.now();
  const news = db.collection('news');
  const due = await news
    .find({
      predicted_direction: { $exists: true },
      published_at: { $lte: new Date(now - 5 * 60000), $gte: new Date(now - 7 * 86400000) },
      $or: [
        { btc_3h_labelled: { $ne: true } },
        { directional_outcome: { $exists: false } },
        // keep the best move updating until the 3-hour window has closed
        { directional_final: { $ne: true } },
        { directional_threshold_pct: { $ne: directionalThresholdPct() } },
        { directional_rule: { $ne: DIRECTIONAL_RULE_VERSION } },
      ],
    })
    .sort({ published_at: 1 })
    .limit(limit)
    .toArray();

  const threshold = directionalThresholdPct();
  let strictDone = 0;
  let directionalDone = 0;
  for (const doc of due as any[]) {
    if (Date.now() - started > budgetMs) break;
    const pub = asDate(doc.published_at);
    if (!pub) continue;
    const startMin = Math.floor(pub.getTime() / 60000);
    const got = await fetchBars(startMin, WINDOW_MINUTES + 2);
    if (!got || !got.bars.length) continue;
    const { bars, source } = got;
    const b0 = bars.find((b) => b.t >= startMin && b.t < startMin + 5);
    if (!b0) continue;
    const p0 = b0.open;
    const b3 = bars.find((b) => b.t >= startMin + WINDOW_MINUTES && b.t < startMin + WINDOW_MINUTES + 5);
    const windowComplete = Boolean(b3) || bars.some((b) => b.t >= startMin + WINDOW_MINUTES - 1);
    const band = neutralBandPct(doc.prediction_engine);
    const set: Record<string, unknown> = {};

    if (doc.directional_final !== true || doc.directional_threshold_pct !== threshold || !doc.directional_outcome || doc.directional_rule !== DIRECTIONAL_RULE_VERSION) {
      const d = directionalOutcome(doc.predicted_direction, p0, bars, startMin, { thresholdPct: threshold, neutralBandPct: band, windowComplete });
      Object.assign(set, {
        directional_max_up_pct: d.maxUpPct,
        directional_max_down_pct: d.maxDownPct,
        directional_best_move_pct: d.bestMovePct,
        directional_best_move_minutes: d.bestMoveMinutes,
        directional_final: windowComplete,
        directional_rule: DIRECTIONAL_RULE_VERSION,
        directional_opposite_reached: d.oppositeReached,
        directional_checked_at: new Date(),
      });
      if (d.outcome) {
        Object.assign(set, {
          directional_outcome: d.outcome,
          directional_minutes: d.minutes,
          directional_threshold_pct: threshold,
          directional_price_source: source,
        });
        if (doc.directional_outcome !== d.outcome) {
          set.directional_decided_at = new Date();
          directionalDone++;
        }
      }
    }

    if (doc.btc_3h_labelled !== true && b3) {
      const s = strictOutcome(p0, b3.open, band);
      Object.assign(set, {
        price_at_news_verified: Math.round(p0 * 100) / 100,
        btc_price_3h_after: Math.round(b3.open * 100) / 100,
        actual_return_3h_pct: s.returnPct,
        target_direction: { BEARISH: 0, NEUTRAL: 1, BULLISH: 2 }[s.actual],
        target_high_impact: Math.abs(s.returnPct) >= 2 ? 1 : 0,
        actual_direction_3h: s.actual,
        prediction_correct_3h: doc.predicted_direction ? doc.predicted_direction === s.actual : null,
        verification_band_pct: band,
        verification_price_source: source,
        btc_3h_labelled: true,
        prediction_verified: true,
        verification_status: 'VERIFIED',
        verified_at: new Date(),
      });
      strictDone++;
    }
    if (!Object.keys(set).length) continue;
    await news.updateOne({ _id: doc._id }, { $set: set });

    const merged = { ...doc, ...set } as any;
    if (merged.btc_3h_labelled === true && merged.actual_direction_3h) {
      await db.collection('prediction_outcomes').updateOne(
        { articleId: String(doc._id) },
        {
          $set: {
            articleId: String(doc._id),
            title: doc.title || '',
            source: doc.source || '',
            impact: doc.impact || '',
            sentiment: String(doc.sentiment || '').toUpperCase(),
            confidence: confidenceOf(doc),
            estimatedChangePct: doc.estimated_price_change_pct ?? null,
            predicted: doc.predicted_direction || null,
            actual: merged.actual_direction_3h,
            return3hPct: merged.actual_return_3h_pct,
            engine: doc.prediction_engine || 'not recorded',
            correct: doc.predicted_direction ? doc.predicted_direction === merged.actual_direction_3h : null,
            directionalOutcome: merged.directional_outcome ?? null,
            directionalThresholdPct: merged.directional_threshold_pct ?? null,
            directionalMinutes: merged.directional_minutes ?? null,
            bestMovePct: merged.directional_best_move_pct ?? null,
            oppositeReached: merged.directional_opposite_reached ?? null,
            directionalRule: merged.directional_rule ?? null,
            bestMoveMinutes: merged.directional_best_move_minutes ?? null,
            // kept so Historical Patterns can show the past week after the 48 h news clean-up
            link: doc.link || null,
            relevance: doc.relevance || doc.relevance_category || null,
            matchedPastEvent: doc.matched_past_event || null,
            publishedAt: pub,
            verifiedAt: merged.verified_at || new Date(),
          },
        },
        { upsert: true }
      );
    }
  }
  return { checked: due.length, strictDone, directionalDone };
}

/**
 * Track-record rows verified before the current directional rule (or before best-move tracking):
 * compute their directional outcome from the real 1-minute prices of their own 3-hour window. Only adds the new fields; the stored
 * prediction, the strict 3-hour result and every price stay exactly as they were.
 */
export async function backfillDirectional(db: Db, { limit = 20, budgetMs = 8000 } = {}) {
  const started = Date.now();
  const col = db.collection('prediction_outcomes');
  const rows = (await col
    .find({
      publishedAt: { $ne: null },
      $or: [
        { directionalOutcome: { $exists: false } },
        { directionalThresholdPct: { $ne: directionalThresholdPct() } },
        { bestMovePct: { $exists: false } },
        { directionalRule: { $ne: DIRECTIONAL_RULE_VERSION } },
      ],
    })
    .sort({ publishedAt: -1 })
    .limit(limit)
    .toArray()) as any[];
  const threshold = directionalThresholdPct();
  let done = 0;
  for (const o of rows) {
    if (Date.now() - started > budgetMs) break;
    const pub = asDate(o.publishedAt);
    if (!pub) continue;
    const startMin = Math.floor(pub.getTime() / 60000);
    const got = await fetchBars(startMin, WINDOW_MINUTES + 2);
    const b0 = got?.bars.find((b) => b.t >= startMin && b.t < startMin + 5);
    if (!got || !b0) continue;
    const complete = got.bars.some((b) => b.t >= startMin + WINDOW_MINUTES - 1);
    const d = directionalOutcome(o.predicted, b0.open, got.bars, startMin, {
      thresholdPct: threshold,
      neutralBandPct: neutralBandPct(o.engine),
      windowComplete: complete,
    });
    if (!d.outcome) continue;
    await col.updateOne(
      { _id: o._id },
      {
        $set: {
          directionalOutcome: d.outcome,
          directionalThresholdPct: threshold,
          directionalMinutes: d.minutes,
          directionalPriceSource: got.source,
          bestMovePct: d.bestMovePct,
          bestMoveMinutes: d.bestMoveMinutes,
          oppositeReached: d.oppositeReached,
          directionalRule: DIRECTIONAL_RULE_VERSION,
        },
      }
    );
    done++;
  }
  return { remaining: rows.length - done, done };
}
