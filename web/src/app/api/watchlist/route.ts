import { NextResponse, type NextRequest } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import { matchWatchKeyword, sanitizeWatchKeywords } from '@/lib/notifications';
import { sessionUserId, unauthorized } from '@/lib/user-session';

export const dynamic = 'force-dynamic';

/** Keyword watchlist + which of the current headlines match it. */
export async function GET() {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  await connectToDatabase();
  const user = await User.findById(userId).select('notificationPreferences.watchKeywords').lean();
  const keywords = sanitizeWatchKeywords((user as any)?.notificationPreferences?.watchKeywords);
  const db = mongoose.connection.db;
  const recent = keywords.length && db
    ? await db.collection('news').find({}, { projection: { title: 1, link: 1, source: 1, predicted_direction: 1, estimated_price_change_pct: 1, impact: 1, published_at: 1 } })
        .sort({ published_at: -1 }).limit(300).toArray()
    : [];
  const matches = recent
    .map((n: any) => ({ keyword: matchWatchKeyword(String(n.title || ''), keywords), n }))
    .filter((m) => m.keyword)
    .slice(0, 40)
    .map(({ keyword, n }) => ({
      keyword,
      id: String(n._id),
      title: n.title,
      link: n.link || '',
      source: n.source || '',
      predictedDirection: n.predicted_direction || 'NEUTRAL',
      estimatedPriceChangePct: n.estimated_price_change_pct || '',
      impact: n.impact || '',
      publishedAt: n.published_at || null,
    }));
  const counts = Object.fromEntries(keywords.map((k) => [k, matches.filter((m) => m.keyword === k).length]));
  return NextResponse.json({ success: true, keywords, counts, matches }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(req: NextRequest) {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  const body = await req.json().catch(() => ({}));
  const keywords = sanitizeWatchKeywords(body?.keywords);
  await connectToDatabase();
  await User.updateOne({ _id: userId }, { $set: { 'notificationPreferences.watchKeywords': keywords } });
  return NextResponse.json({ success: true, keywords, message: 'Watchlist saved' });
}
