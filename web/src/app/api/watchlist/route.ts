import { NextResponse, type NextRequest } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import { matchWatchKeyword, sanitizeWatchKeywords } from '@/lib/notifications';
import { sessionUserId, unauthorized } from '@/lib/user-session';
import AlertNotification from '@/models/AlertNotification';
import { canEmailUser, sendPersonalAlertEmail } from '@/lib/email';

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
  await alertFreshMatches(userId, matches).catch((e) => console.error('watchlist alert', e?.message));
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

/**
 * Watchlist hits from the last 24 h that this user has not been alerted about yet: create the in-app alert
 * and e-mail the signed-in user once (the pipeline does the same for every user on each cycle).
 */
async function alertFreshMatches(userId: string, matches: Array<{ keyword: string | null; id: string; title: string; link: string; source: string; predictedDirection: string; estimatedPriceChangePct: string; impact: string; publishedAt: any }>) {
  const fresh = matches.filter((m) => m.publishedAt && Date.now() - new Date(m.publishedAt).getTime() < 24 * 3600 * 1000);
  const created: typeof fresh = [];
  for (const m of fresh.slice(0, 10)) {
    const res = await AlertNotification.updateOne(
      { userId, articleId: m.id },
      {
        $setOnInsert: {
          userId,
          articleId: m.id,
          title: m.title,
          source: m.source,
          link: m.link,
          predictedDirection: m.predictedDirection,
          estimatedPriceChangePct: m.estimatedPriceChangePct || '0.00%',
          impactLevel: m.impact || 'LOW IMPACT',
          priority: 'HIGH',
          topic: 'Watchlist',
          watchKeyword: m.keyword || '',
          channelsDispatched: ['in_app'],
          deliveryMode: 'immediate',
          digestSent: true,
          publishedAt: m.publishedAt,
        },
      },
      { upsert: true }
    );
    if (res.upsertedCount === 1) created.push(m);
  }
  if (!created.length) return;
  const user = await User.findById(userId).select('email isVerified notificationPreferences.channels').lean();
  if (!canEmailUser(user)) return;
  await sendPersonalAlertEmail(
    (user as any).email,
    `FinTrack watchlist: ${created.length} headline(s) matched ${[...new Set(created.map((m) => m.keyword))].join(', ')}`,
    created.map((m) => `[${m.keyword}] ${m.title} (${m.source}) - predicted ${m.predictedDirection} ${m.estimatedPriceChangePct}`),
    created[0].link || undefined
  );
  await AlertNotification.updateMany({ userId, articleId: { $in: created.map((m) => m.id) } }, { $addToSet: { channelsDispatched: 'email' } });
}
