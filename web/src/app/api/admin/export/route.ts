import { type NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import mongoose from 'mongoose';
import { authOptions } from '@/lib/auth-options';
import { isCurrentAdmin } from '@/lib/admin-auth';
import connectToDatabase from '@/lib/mongoose';
import { loadOutcomes } from '@/lib/track-record';

export const dynamic = 'force-dynamic';

function csv(rows: Record<string, unknown>[], columns: string[]): string {
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v);
    // neutralise spreadsheet formula injection and quote
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => esc(r[c])).join(','))].join('\r\n');
}

/** CSV exports for the FYP report: verified predictions, news predictions, alerts, users (no secrets). */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!(await isCurrentAdmin(session))) return Response.json({ error: 'Forbidden' }, { status: 403 });
  const type = req.nextUrl.searchParams.get('type') || 'outcomes';
  const days = Math.min(365, Math.max(1, Number(req.nextUrl.searchParams.get('days')) || 30));
  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) return Response.json({ error: 'Database unavailable' }, { status: 503 });
  const since = new Date(Date.now() - days * 86400000);

  let body: string;
  if (type === 'outcomes') {
    const rows = await loadOutcomes(db as any, days);
    body = csv(rows as any, ['articleId', 'publishedAt', 'verifiedAt', 'source', 'title', 'impact', 'sentiment', 'confidence', 'predicted', 'actual', 'return3hPct', 'correct']);
  } else if (type === 'news') {
    const rows = await db.collection('news').find({}).sort({ published_at: -1 }).limit(5000).toArray();
    body = csv(
      rows.map((n: any) => ({ ...n, _id: String(n._id) })),
      ['_id', 'published_at', 'source', 'title', 'link', 'sentiment', 'score', 'relevance', 'impact', 'predicted_direction', 'estimated_price_change_pct', 'price_at_news', 'actual_direction_3h', 'actual_return_3h_pct', 'prediction_correct_3h']
    );
  } else if (type === 'alerts') {
    const rows = await db.collection('alertnotifications').find({ createdAt: { $gte: since } }).sort({ createdAt: -1 }).limit(20000).toArray();
    body = csv(
      rows.map((a: any) => ({ ...a, _id: String(a._id), userId: String(a.userId), channelsDispatched: (a.channelsDispatched || []).join('|') })),
      ['_id', 'createdAt', 'userId', 'title', 'topic', 'impactLevel', 'priority', 'confidence', 'predictedDirection', 'deliveryMode', 'channelsDispatched', 'isRead', 'isDismissed', 'watchKeyword']
    );
  } else if (type === 'users') {
    const rows = await db.collection('users').find({}, { projection: { name: 1, email: 1, role: 1, isActive: 1, isVerified: 1, phoneVerified: 1, whatsappOptIn: 1, createdAt: 1, 'notificationPreferences.batchingMode': 1 } }).toArray();
    body = csv(
      rows.map((u: any) => ({ ...u, _id: String(u._id), batchingMode: u.notificationPreferences?.batchingMode || '' })),
      ['_id', 'name', 'email', 'role', 'isActive', 'isVerified', 'phoneVerified', 'whatsappOptIn', 'batchingMode', 'createdAt']
    );
  } else {
    return Response.json({ error: 'Unknown export type' }, { status: 400 });
  }
  return new Response('﻿' + body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="fintrack-${type}-${new Date().toISOString().slice(0, 10)}.csv"`,
      'Cache-Control': 'no-store',
    },
  });
}
