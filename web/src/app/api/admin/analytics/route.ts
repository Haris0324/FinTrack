import { NextResponse, type NextRequest } from 'next/server';
import { getServerSession } from 'next-auth/next';
import mongoose from 'mongoose';
import { authOptions } from '@/lib/auth-options';
import { isCurrentAdmin } from '@/lib/admin-auth';
import connectToDatabase from '@/lib/mongoose';
import { loadOutcomes, summarizeOutcomes } from '@/lib/track-record';
import { backfillDirectional, verifyDuePredictions } from '@/lib/prediction-verify';
import { DIRECTIONAL_RULE_TEXT, directionalThresholdPct } from '@/lib/prediction-scoring';
import { webPushConfigured } from '@/lib/web-push-server';
import { whatsappChannelConfigured, whatsappProviderConfigured } from '@/lib/whatsapp-provider';

export const dynamic = 'force-dynamic';

/** Live model performance + notification / feature engagement for the admin panel. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!(await isCurrentAdmin(session))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const days = Math.min(365, Math.max(1, Number(req.nextUrl.searchParams.get('days')) || 30));
  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });
  const since = new Date(Date.now() - days * 86400000);
  const since7 = new Date(Date.now() - 7 * 86400000);

  await verifyDuePredictions(db as any, { limit: 10, budgetMs: 6000 }).catch(() => null);
  await backfillDirectional(db as any, { limit: 10, budgetMs: 4000 }).catch(() => null);
  const alerts = db.collection('alertnotifications');
  const [
    performance,
    channelAgg,
    modeAgg,
    readAgg,
    dailyAlerts,
    users,
    pushUsers,
    phoneVerified,
    whatsappOptIn,
    waAgg,
    exchangeConnAgg,
    exchangeOrderAgg,
    paperAccounts,
    paperTrades,
    targetsAgg,
    savedCount,
    watchUsers,
    announcements,
    activeUsers7d,
  ] = await Promise.all([
    loadOutcomes(db as any, days).then(summarizeOutcomes),
    alerts.aggregate([{ $match: { createdAt: { $gte: since } } }, { $unwind: '$channelsDispatched' }, { $group: { _id: '$channelsDispatched', count: { $sum: 1 } } }]).toArray(),
    alerts.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$deliveryMode', count: { $sum: 1 } } }]).toArray(),
    alerts.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: null, total: { $sum: 1 }, read: { $sum: { $cond: ['$isRead', 1, 0] } }, dismissed: { $sum: { $cond: ['$isDismissed', 1, 0] } } } }]).toArray(),
    alerts.aggregate([
      { $match: { createdAt: { $gte: since7 } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } }, count: { $sum: 1 }, high: { $sum: { $cond: [{ $eq: ['$impactLevel', 'HIGH IMPACT'] }, 1, 0] } } } },
      { $sort: { _id: 1 } },
    ]).toArray(),
    db.collection('users').countDocuments(),
    db.collection('users').countDocuments({ 'pushSubscriptions.0': { $exists: true } }),
    db.collection('users').countDocuments({ phoneVerified: true }),
    db.collection('users').countDocuments({ whatsappOptIn: true }),
    db.collection('whatsapp_broadcasts').aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$webhookDelivered', count: { $sum: 1 } } }]).toArray(),
    db.collection('exchangeconnections').aggregate([{ $group: { _id: '$environment', count: { $sum: 1 } } }]).toArray(),
    db.collection('exchangeorders').aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: { env: '$environment', status: '$status' }, count: { $sum: 1 }, notional: { $sum: { $ifNull: ['$estimatedNotionalUsd', 0] } } } },
    ]).toArray(),
    db.collection('paperaccounts').countDocuments(),
    db.collection('papertrades').aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$followedSignal', count: { $sum: 1 }, pnl: { $sum: '$realizedPnlUsd' } } }]).toArray(),
    db.collection('pricetargets').aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray(),
    db.collection('savedarticles').countDocuments(),
    db.collection('users').countDocuments({ 'notificationPreferences.watchKeywords.0': { $exists: true } }),
    db.collection('announcements').countDocuments({ createdAt: { $gte: since } }),
    db.collection('activitylogs').distinct('userId', { createdAt: { $gte: since7 } }).then((ids) => ids.length),
  ]);

  const toMap = (rows: any[]) => Object.fromEntries(rows.map((r) => [String(r._id), r.count]));
  const read = readAgg[0] || { total: 0, read: 0, dismissed: 0 };
  const rate = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

  return NextResponse.json(
    {
      success: true,
      days,
      performance: { ...performance, ruleText: DIRECTIONAL_RULE_TEXT(directionalThresholdPct()) },
      notifications: {
        byChannel: toMap(channelAgg),
        byDeliveryMode: toMap(modeAgg),
        total: read.total,
        readRatePct: rate(read.read, read.total),
        dismissRatePct: rate(read.dismissed, read.total),
        daily: dailyAlerts.map((d: any) => ({ date: d._id, count: d.count, high: d.high })),
        whatsappPosts: { delivered: toMap(waAgg)['true'] || 0, failed: toMap(waAgg)['false'] || 0 },
        providers: {
          webPush: webPushConfigured(),
          whatsappOtp: whatsappProviderConfigured(),
          whatsappChannel: whatsappChannelConfigured(),
          email: Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS),
        },
      },
      users: {
        total: users,
        activeLast7d: activeUsers7d,
        withPush: pushUsers,
        phoneVerified,
        whatsappFollowers: whatsappOptIn,
        withWatchlist: watchUsers,
      },
      features: {
        exchangeConnections: toMap(exchangeConnAgg),
        exchangeOrders: exchangeOrderAgg.map((r: any) => ({ environment: r._id.env, status: r._id.status, count: r.count, notionalUsd: Math.round(r.notional * 100) / 100 })),
        paperAccounts,
        paperTrades: {
          manual: paperTrades.find((r: any) => r._id === false)?.count || 0,
          followingSignal: paperTrades.find((r: any) => r._id === true)?.count || 0,
          signalRealizedPnlUsd: Math.round((paperTrades.find((r: any) => r._id === true)?.pnl || 0) * 100) / 100,
        },
        priceTargets: toMap(targetsAgg),
        savedArticles: savedCount,
        announcements,
      },
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
