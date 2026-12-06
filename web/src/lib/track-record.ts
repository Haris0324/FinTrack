/**
 * Live model track record: every prediction the pipeline verified against the
 * real BTC price 3 hours later (prediction_outcomes), plus verified articles
 * still in the news collection that were not copied yet.
 */
import type { Db } from 'mongodb';

export type Outcome = {
  articleId: string;
  title?: string;
  source?: string;
  impact?: string;
  sentiment?: string;
  confidence?: number | null;
  predicted?: string | null;
  actual: string;
  return3hPct: number;
  correct: boolean | null;
  publishedAt?: Date | null;
  verifiedAt?: Date | null;
};

const DIRS = ['BULLISH', 'NEUTRAL', 'BEARISH'] as const;

function confidenceOf(doc: any): number | null {
  const vals = Object.values(doc?.direction_probabilities || {}).filter((v): v is number => typeof v === 'number');
  if (vals.length) {
    const top = Math.max(...vals);
    return Math.round(top <= 1 ? top * 100 : top);
  }
  return typeof doc?.score === 'number' ? Math.round(doc.score <= 1 ? doc.score * 100 : doc.score) : null;
}

export async function loadOutcomes(db: Db, days: number): Promise<Outcome[]> {
  const since = new Date(Date.now() - days * 86400000);
  const stored = (await db
    .collection('prediction_outcomes')
    .find({ verifiedAt: { $gte: since } })
    .sort({ verifiedAt: -1 })
    .limit(20000)
    .toArray()) as any[];
  const seen = new Set(stored.map((o) => String(o.articleId)));
  const fromNews = (await db
    .collection('news')
    .find({ prediction_verified: true, verified_at: { $gte: since } })
    .project({ title: 1, source: 1, impact: 1, sentiment: 1, score: 1, direction_probabilities: 1, predicted_direction: 1, actual_direction_3h: 1, actual_return_3h_pct: 1, prediction_correct_3h: 1, published_at: 1, verified_at: 1 })
    .limit(5000)
    .toArray()) as any[];
  const extra: Outcome[] = fromNews
    .filter((n) => !seen.has(String(n._id)))
    .map((n) => ({
      articleId: String(n._id),
      title: n.title,
      source: n.source,
      impact: n.impact,
      sentiment: String(n.sentiment || '').toUpperCase(),
      confidence: confidenceOf(n),
      predicted: n.predicted_direction || null,
      actual: n.actual_direction_3h,
      return3hPct: Number(n.actual_return_3h_pct),
      correct: typeof n.prediction_correct_3h === 'boolean' ? n.prediction_correct_3h : null,
      publishedAt: n.published_at || null,
      verifiedAt: n.verified_at || null,
    }));
  return [
    ...stored.map((o) => ({ ...o, articleId: String(o.articleId), return3hPct: Number(o.return3hPct) })),
    ...extra,
  ].filter((o) => o.actual && Number.isFinite(o.return3hPct));
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

export function summarizeOutcomes(outcomes: Outcome[]) {
  const scored = outcomes.filter((o) => typeof o.correct === 'boolean' && o.predicted);
  const correct = scored.filter((o) => o.correct).length;

  // majority-class baseline: always predicting the most common actual direction
  const actualCounts = Object.fromEntries(DIRS.map((d) => [d, scored.filter((o) => o.actual === d).length]));
  const majority = Math.max(0, ...Object.values(actualCounts));

  const confusion = DIRS.map((p) => ({
    predicted: p,
    ...Object.fromEntries(DIRS.map((a) => [a, scored.filter((o) => o.predicted === p && o.actual === a).length])),
  }));

  // per-class recall (balanced accuracy)
  const recalls = DIRS.map((d) => {
    const n = scored.filter((o) => o.actual === d).length;
    return n ? scored.filter((o) => o.actual === d && o.predicted === d).length / n : null;
  }).filter((v): v is number => v !== null);
  const balanced = recalls.length ? Math.round((recalls.reduce((a, b) => a + b, 0) / recalls.length) * 1000) / 10 : null;

  const buckets = [50, 60, 70, 80, 90].map((lo) => {
    const rows = scored.filter((o) => typeof o.confidence === 'number' && o.confidence >= lo && o.confidence < lo + 10);
    return { range: `${lo}-${lo + 10}%`, count: rows.length, accuracy: pct(rows.filter((o) => o.correct).length, rows.length) };
  });

  const byDayMap = new Map<string, { total: number; correct: number }>();
  for (const o of scored) {
    const d = new Date(o.verifiedAt || o.publishedAt || Date.now()).toISOString().slice(0, 10);
    const cur = byDayMap.get(d) || { total: 0, correct: 0 };
    cur.total += 1;
    cur.correct += o.correct ? 1 : 0;
    byDayMap.set(d, cur);
  }
  const byDay = [...byDayMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => ({ date, total: v.total, accuracy: pct(v.correct, v.total) }));

  const group = (key: 'source' | 'impact') => {
    const m = new Map<string, { total: number; correct: number }>();
    for (const o of scored) {
      const k = String(o[key] || 'Unknown');
      const cur = m.get(k) || { total: 0, correct: 0 };
      cur.total += 1;
      cur.correct += o.correct ? 1 : 0;
      m.set(k, cur);
    }
    return [...m.entries()]
      .map(([name, v]) => ({ name, total: v.total, accuracy: pct(v.correct, v.total) }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 12);
  };

  // "follow the signal" average 3h return: +ret for BULLISH, -ret for BEARISH, ignore NEUTRAL
  const directional = scored.filter((o) => o.predicted === 'BULLISH' || o.predicted === 'BEARISH');
  const signalReturns = directional.map((o) => (o.predicted === 'BULLISH' ? o.return3hPct : -o.return3hPct));
  const avgSignalReturn = signalReturns.length
    ? Math.round((signalReturns.reduce((a, b) => a + b, 0) / signalReturns.length) * 1000) / 1000
    : null;

  return {
    verified: outcomes.length,
    scored: scored.length,
    accuracy: pct(correct, scored.length),
    baselineAccuracy: pct(majority, scored.length),
    balancedAccuracy: balanced,
    actualDistribution: actualCounts,
    confusion,
    confidenceBuckets: buckets,
    byDay,
    bySource: group('source'),
    byImpact: group('impact'),
    directionalSignals: directional.length,
    directionalHitRate: pct(directional.filter((o) => o.correct).length, directional.length),
    avgSignalReturn3hPct: avgSignalReturn,
    recent: outcomes.slice(0, 25).map((o) => ({
      title: o.title || '',
      source: o.source || '',
      predicted: o.predicted,
      actual: o.actual,
      return3hPct: o.return3hPct,
      correct: o.correct,
      confidence: o.confidence ?? null,
      verifiedAt: o.verifiedAt || null,
    })),
  };
}
