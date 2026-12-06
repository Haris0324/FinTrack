import mongoose from 'mongoose';

/** Most recent FinTrack prediction stored by the pipeline (real data, no defaults). */
export async function latestPredictionSignal() {
  const db = mongoose.connection.db;
  if (!db) return null;
  const art = await db
    .collection('news')
    .find(
      { predicted_direction: { $in: ['BULLISH', 'BEARISH', 'NEUTRAL'] } },
      { projection: { title: 1, predicted_direction: 1, estimated_price_change_pct: 1, impact: 1, published_at: 1, direction_probabilities: 1, source: 1 } }
    )
    .sort({ published_at: -1 })
    .limit(1)
    .next();
  if (!art) return null;
  const probs = Object.values((art as any).direction_probabilities || {}).filter((v): v is number => typeof v === 'number');
  return {
    articleId: String(art._id),
    title: String(art.title || ''),
    source: String((art as any).source || ''),
    predictedDirection: String(art.predicted_direction),
    estimatedPriceChangePct: String(art.estimated_price_change_pct || ''),
    impact: String(art.impact || ''),
    confidence: probs.length ? Math.round(Math.max(...probs) <= 1 ? Math.max(...probs) * 100 : Math.max(...probs)) : null,
    publishedAt: art.published_at || null,
  };
}
