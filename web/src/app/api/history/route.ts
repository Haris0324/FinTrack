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
    const start = modelMetadata?.train_start || modelMetadata?.data_start || null;
    const endDate = modelMetadata?.train_end || modelMetadata?.data_end || null;
    const dataCoverage = start
      ? `${String(start).slice(0, 10)} → ${endDate ? String(endDate).slice(0, 10) : 'now'}`
      : null;

    const similarEvents = newsWithSimilarity.slice(0, 8).map((item: any) => {
      const pubDate = new Date(item.published_at || item.scraped_at || item.createdAt || Date.now());
      const sim = pctNum(item.historical_pattern_similarity);
      const probs = Object.values(item.direction_probabilities || {}).filter((v): v is number => typeof v === 'number');
      const conf = probs.length ? Math.max(...probs) : typeof item.score === 'number' ? item.score : null;
      const rel = String(item.relevance || '').toLowerCase();
      const category = rel.includes('bitcoin') ? 'Bitcoin' : rel.includes('global') || rel.includes('macro') ? 'Macro Economics' : rel.includes('crypto') ? 'Crypto Market' : 'Market Event';
      return {
        _id: item._id.toString(),
        date: pubDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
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
        category,
        link: item.link,
      };
    });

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
      },
      { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate' } }
    );
  } catch (error) {
    console.error('Error fetching historical patterns:', error);
    return NextResponse.json({ error: 'Failed to fetch historical patterns data' }, { status: 500 });
  }
}
