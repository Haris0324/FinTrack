import { NextResponse } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongoose';
import { backfillDirectional, verifyDuePredictions } from '@/lib/prediction-verify';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/** Settles due predictions. Safe to call from any uptime pinger (e.g. cron-job.org every 10 min). */
export async function GET() {
  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  const verify = await verifyDuePredictions(db as any, { limit: 40, budgetMs: 20000 });
  const backfill = await backfillDirectional(db as any, { limit: 20, budgetMs: 6000 });
  return NextResponse.json({ success: true, verify, backfill }, { headers: { 'Cache-Control': 'no-store' } });
}
