import { NextResponse, type NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import mongoose from 'mongoose';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import { loadOutcomes, summarizeOutcomes } from '@/lib/track-record';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const days = Math.min(365, Math.max(1, Number(req.nextUrl.searchParams.get('days')) || 30));
  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  const outcomes = await loadOutcomes(db as any, days);
  const summary = summarizeOutcomes(outcomes);
  let offline: Record<string, unknown> | null = null;
  try {
    offline = (await import('@/data/model_metadata.json')).default as Record<string, unknown>;
  } catch {}
  return NextResponse.json(
    {
      success: true,
      days,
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
