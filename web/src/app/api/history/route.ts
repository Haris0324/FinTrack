import { NextResponse } from 'next/server';
import connectToDatabase from '@/lib/mongoose';
import mongoose from 'mongoose';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getHistoricalEvents } from '@/lib/historical-events';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export type { HistoricalEvent } from '@/lib/historical-events';

async function readModelMetadata(): Promise<any> {
  for (const p of [path.join(process.cwd(), 'src', 'data', 'model_metadata.json'), path.join(process.cwd(), 'web', 'src', 'data', 'model_metadata.json')]) {
    try {
      return JSON.parse(await readFile(p, 'utf8'));
    } catch {}
  }
  return null;
}

const pctNum = (v: unknown) => {
  const n = parseFloat(String(v ?? '').replace('%', ''));
  return Number.isFinite(n) ? n : null;
};

export async function GET() {
  try {
    await connectToDatabase();
    if (!mongoose.connection.db) throw new Error('Database connection not established');
    const collection = mongoose.connection.db.collection('news');

    const [modelMetadata, historicalEvents, newsWithSimilarity] = await Promise.all([
      readModelMetadata(),
      getHistoricalEvents(),
      collection
        .find({ historical_pattern_similarity: { $exists: true } })
        .sort({ published_at: -1, scraped_at: -1, createdAt: -1 })
        .limit(500)
        .toArray(),
    ]);

    const twentyFourHoursAgo = new Date(Date.now() - 24 * 3600 * 1000);
    const sims = newsWithSimilarity.map((n: any) => pctNum(n.historical_pattern_similarity)).filter((v): v is number => v !== null);
    const similarEventsToday = newsWithSimilarity.filter((n: any) => new Date(n.published_at || n.scraped_at || n.createdAt) >= twentyFourHoursAgo).length;

    // training-data coverage, from the model metadata the trainer writes
    // the trainer writes train_range / test_range as [first, last] timestamps
    const first = (v: unknown) => (Array.isArray(v) ? v[0] : null);
    const last = (v: unknown) => (Array.isArray(v) ? v[v.length - 1] : null);
    const start = modelMetadata?.train_start || modelMetadata?.data_start || first(modelMetadata?.train_range) || first(modelMetadata?.test_range) || null;
    const endDate = modelMetadata?.train_end || modelMetadata?.data_end || last(modelMetadata?.test_range) || last(modelMetadata?.train_range) || null;
    const dataCoverage = start
      ? `${String(start).slice(0, 10)} → ${endDate ? String(endDate).slice(0, 10) : 'now'}`
      : null;

    // Past week of analysed news. The news feed only keeps ~48 hours, so older days come from the
    // permanent track-record rows (prediction_outcomes), which also carry the real 3-hour result.
    const weekAgo = new Date(Date.now() - 7 * 86400000);
    const outcomes = (await mongoose.connection.db
      .collection('prediction_outcomes')
      .find({ publishedAt: { $gte: weekAgo } })
      .sort({ publishedAt: -1 })
      .limit(400)
      .toArray()) as any[];
    const outcomeById = new Map(outcomes.map((o) => [String(o.articleId), o]));

    const categoryOf = (item: any) => {
      const rel = String(item.relevance || item.relevance_category || '').toLowerCase();
      return rel.includes('bitcoin') ? 'Bitcoin' : rel.includes('global') || rel.includes('macro') ? 'Macro Economics' : rel.includes('crypto') ? 'Crypto Market' : 'Market Event';
    };
    const fmtDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

    const fromNews = newsWithSimilarity
      .filter((item: any) => new Date(item.published_at || item.scraped_at || item.createdAt || 0) >= weekAgo)
      .map((item: any) => {
        const pubDate = new Date(item.published_at || item.scraped_at || item.createdAt || Date.now());
        const sim = pctNum(item.historical_pattern_similarity);
        const probs = Object.values(item.direction_probabilities || {}).filter((v): v is number => typeof v === 'number');
        const conf = probs.length ? Math.max(...probs) : typeof item.score === 'number' ? item.score : null;
        const o = outcomeById.get(item._id.toString());
        return {
          _id: item._id.toString(),
          publishedAt: pubDate.toISOString(),
          date: fmtDate(pubDate),
          // real nearest past headline (relevance filter); older articles only have the model's confidence
          match: item.matched_past_event
            ? `${Math.round(item.matched_past_event.similarity * 100)}% similar to a past event`
            : sim !== null ? `${sim.toFixed(1)}% model confidence` : 'n/a',
          similarityNum: item.matched_past_event ? Math.round(item.matched_past_event.similarity * 100) : sim ?? 0,
          pastEvent: item.matched_past_event || null,
          title: item.title,
          impact: item.estimated_price_change_pct || '—',
          direction: item.predicted_direction || 'NEUTRAL',
          confidence: conf !== null ? `${Math.round(conf <= 1 ? conf * 100 : conf)}%` : '—',
          source: item.source || 'Unknown source',
          sentiment: item.sentiment || 'NEUTRAL',
          category: categoryOf(item),
          link: item.link,
          actual: item.actual_direction_3h || o?.actual || null,
          actualReturn3hPct: typeof item.actual_return_3h_pct === 'number' ? item.actual_return_3h_pct : typeof o?.return3hPct === 'number' ? o.return3hPct : null,
          directionalOutcome: item.directional_outcome || o?.directionalOutcome || null,
        };
      });
    const seen = new Set(fromNews.map((e) => e._id));
    const fromOutcomes = outcomes
      .filter((o) => !seen.has(String(o.articleId)))
      .map((o) => {
        const pubDate = new Date(o.publishedAt);
        return {
          _id: String(o.articleId),
          publishedAt: pubDate.toISOString(),
          date: fmtDate(pubDate),
          match: o.matchedPastEvent ? `${Math.round(o.matchedPastEvent.similarity * 100)}% similar to a past event` : typeof o.confidence === 'number' ? `${o.confidence}% model confidence` : 'n/a',
          similarityNum: o.matchedPastEvent ? Math.round(o.matchedPastEvent.similarity * 100) : typeof o.confidence === 'number' ? o.confidence : 0,
          pastEvent: o.matchedPastEvent || null,
          title: o.title,
          impact: o.estimatedChangePct || '—',
          direction: o.predicted || 'NEUTRAL',
          confidence: typeof o.confidence === 'number' ? `${o.confidence}%` : '—',
          source: o.source || 'Unknown source',
          sentiment: o.sentiment || 'NEUTRAL',
          category: categoryOf(o),
          link: o.link || null,
          actual: o.actual || null,
          actualReturn3hPct: typeof o.return3hPct === 'number' ? o.return3hPct : null,
          directionalOutcome: o.directionalOutcome || null,
        };
      });
    const similarEvents = [...fromNews, ...fromOutcomes]
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
      .slice(0, 250);
    const daysCovered = [...new Set(similarEvents.map((e) => e.publishedAt.slice(0, 10)))];

    return NextResponse.json(
      {
        stats: {
          historicalEventsCount: typeof modelMetadata?.n_train_samples === 'number' ? modelMetadata.n_train_samples : null,
          dataCoverage,
          patternMatchRate: sims.length ? `${(sims.reduce((a, b) => a + b, 0) / sims.length).toFixed(1)}%` : null,
          similarEventsToday,
        },
        historicalEvents,
        similarEvents,
        daysCovered,
      },
      { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate' } }
    );
  } catch (error) {
    console.error('Error fetching historical patterns:', error);
    return NextResponse.json({ error: 'Failed to fetch historical patterns data' }, { status: 500 });
  }
}
