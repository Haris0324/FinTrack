import { NextResponse, type NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import mongoose from 'mongoose';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import { confidenceCoverage, loadOutcomes, summarizeOutcomes } from '@/lib/track-record';
import { backfillDirectional, verifyDuePredictions } from '@/lib/prediction-verify';
import { DIRECTIONAL_RULE_TEXT, directionalThresholdPct } from '@/lib/prediction-scoring';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const days = Math.min(365, Math.max(1, Number(req.nextUrl.searchParams.get('days')) || 30));
  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  // settle anything that is due before reading, so the page never waits for the pipeline
  await verifyDuePredictions(db as any, { limit: 10, budgetMs: 6000 }).catch(() => null);
  await backfillDirectional(db as any, { limit: 10, budgetMs: 5000 }).catch(() => null);
  const all = await loadOutcomes(db as any, days);
  // optional confidence threshold: the model "abstains" on calls below it (shown openly with coverage)
  const minConfidence = Math.min(95, Math.max(0, Number(req.nextUrl.searchParams.get('minConfidence')) || 0));
  const outcomes = minConfidence ? all.filter((o) => typeof o.confidence === 'number' && o.confidence >= minConfidence) : all;
  const summary = summarizeOutcomes(outcomes);
  let offline: Record<string, unknown> | null = null;
  try {
    offline = (await import('@/data/model_metadata.json')).default as Record<string, unknown>;
  } catch {}
  return NextResponse.json(
    {
      success: true,
      days,
      minConfidence,
      coverage: confidenceCoverage(all, minConfidence),
      ruleText: DIRECTIONAL_RULE_TEXT(directionalThresholdPct()),
      ...summary,
      offlineModel: offline
        ? {
            version: offline.version ?? null,
            directionAccuracy: offline.direction_accuracy ?? null,
            directionBaseline: offline.direction_majority_baseline ?? null,
            balancedAccuracy: offline.direction_balanced_accuracy ?? null,
            impactAccuracy: offline.impact_accuracy ?? null,
            trainSamples: offline.n_train_samples ?? null,
          }
        : null,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
