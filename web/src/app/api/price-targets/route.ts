import { NextResponse, type NextRequest } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongoose';
import PriceTarget from '@/models/PriceTarget';
import AlertNotification from '@/models/AlertNotification';
import { getLiveBtcPrice } from '@/lib/btc-price';
import { sessionUserId, unauthorized } from '@/lib/user-session';
import User from '@/models/User';
import { canEmailUser, sendPersonalAlertEmail } from '@/lib/email';

export const dynamic = 'force-dynamic';
const MAX_ACTIVE = 10;

/** Trigger this user's targets that the live price already crossed (the pipeline does the same for everyone). */
async function evaluate(userId: string, price: number) {
  const active = await PriceTarget.find({ userId, status: 'active' });
  for (const t of active) {
    const hit = (t.direction === 'above' && price >= t.targetPrice) || (t.direction === 'below' && price <= t.targetPrice);
    if (!hit) continue;
    const res = await PriceTarget.updateOne(
      { _id: t._id, status: 'active' },
      { $set: { status: 'triggered', triggeredAt: new Date(), triggeredPrice: Math.round(price * 100) / 100 } }
    );
    if (res.modifiedCount !== 1) continue;
    const key = `target:${t._id}`;
    const ins = await AlertNotification.updateOne(
      { userId, articleId: key },
      {
        $setOnInsert: {
          userId,
          articleId: key,
          title: `Price target hit: BTC is ${t.direction} $${Math.round(t.targetPrice).toLocaleString()} (now $${Math.round(price).toLocaleString()})${t.note ? ` — ${t.note}` : ''}`,
          source: 'Your price target',
          confidence: 100,
          predictedDirection: t.direction === 'above' ? 'BULLISH' : 'BEARISH',
          estimatedPriceChangePct: '0.00%',
          impactLevel: 'HIGH IMPACT',
          priority: 'CRITICAL',
          topic: 'Market',
          channelsDispatched: ['in_app'],
          deliveryMode: 'immediate',
          digestSent: true,
          priceAtAlert: price,
          publishedAt: new Date(),
        },
      },
      { upsert: true }
    );
    // e-mail the signed-in owner of the target (once, when the alert is first created)
    if (ins.upsertedCount === 1) {
      const user = await User.findById(userId).select('email isVerified notificationPreferences.channels').lean();
      if (canEmailUser(user, 'priceAlerts')) {
        const appUrl = process.env.APP_URL || process.env.NEXTAUTH_URL || '';
        await sendPersonalAlertEmail(
          (user as any).email,
          `FinTrack: BTC price target hit (${t.direction} $${Math.round(t.targetPrice).toLocaleString()})`,
          [`BTC is now $${Math.round(price).toLocaleString()}, ${t.direction} your target of $${Math.round(t.targetPrice).toLocaleString()}.`, ...(t.note ? [`Your note: ${t.note}`] : [])],
          appUrl ? `${appUrl}/dashboard/watchlist` : undefined
        )
          .then(() => AlertNotification.updateOne({ userId, articleId: key }, { $addToSet: { channelsDispatched: 'email' } }))
          .catch((e) => console.error('price target e-mail', e?.message));
      }
    }
  }
}

export async function GET() {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  await connectToDatabase();
  const live = await getLiveBtcPrice();
  if (live) await evaluate(userId, live.price);
  const targets = await PriceTarget.find({ userId, status: { $ne: 'cancelled' } }).sort({ status: 1, createdAt: -1 }).limit(50).lean();
  return NextResponse.json(
    { success: true, price: live?.price ?? null, priceSource: live?.source ?? null, targets: targets.map((t: any) => ({ ...t, _id: String(t._id) })) },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  const body = await req.json().catch(() => ({}));
  const targetPrice = Number(body?.targetPrice);
  if (!Number.isFinite(targetPrice) || targetPrice < 1 || targetPrice > 10_000_000) {
    return NextResponse.json({ error: 'Enter a valid target price in USD.' }, { status: 400 });
  }
  await connectToDatabase();
  if ((await PriceTarget.countDocuments({ userId, status: 'active' })) >= MAX_ACTIVE) {
    return NextResponse.json({ error: `You can have at most ${MAX_ACTIVE} active targets.` }, { status: 400 });
  }
  const live = await getLiveBtcPrice();
  if (!live) return NextResponse.json({ error: 'Live BTC price unavailable right now. Try again shortly.' }, { status: 503 });
  // direction follows from where the target sits relative to the current price
  const direction = targetPrice > live.price ? 'above' : 'below';
  if (Math.abs(targetPrice - live.price) / live.price < 0.001) {
    return NextResponse.json({ error: 'Target is practically the current price; choose a level further away.' }, { status: 400 });
  }
  const t = await PriceTarget.create({
    userId,
    direction,
    targetPrice: Math.round(targetPrice * 100) / 100,
    priceAtCreation: live.price,
    note: String(body?.note || '').slice(0, 120),
  });
  return NextResponse.json({
    success: true,
    message: `You'll be alerted when BTC goes ${direction} $${Math.round(targetPrice).toLocaleString()}.`,
    target: { ...t.toObject(), _id: String(t._id) },
  });
}

export async function DELETE(req: NextRequest) {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  const id = req.nextUrl.searchParams.get('id');
  if (!id || !mongoose.isValidObjectId(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  await connectToDatabase();
  const res = await PriceTarget.updateOne({ _id: id, userId }, { $set: { status: 'cancelled' } });
  if (!res.matchedCount) return NextResponse.json({ error: 'Target not found' }, { status: 404 });
  return NextResponse.json({ success: true, message: 'Target removed' });
}
