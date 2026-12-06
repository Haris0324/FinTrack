import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import AlertNotification from '@/models/AlertNotification';
import ActivityLog from '@/models/ActivityLog';
import mongoose from 'mongoose';
import { getLiveBtcPrice } from '@/lib/btc-price';
import {
  getWhatsAppChannelInfo,
  postToWhatsAppChannel,
  whatsappChannelConfigured,
} from '@/lib/whatsapp-provider';
import { sendWebPush, userPushSubscriptions, webPushConfigured } from '@/lib/web-push-server';
import {
  classifyImpactTier,
  detectArticleTopic,
  dispatchWhatsAppWebhook,
  formatWhatsAppPredictionMessage,
  isWithinQuietHours,
  mergeNotificationPreferences,
  predictionConfidence,
  matchWatchKeyword,
} from '@/lib/notifications';
import { sendNewsAlertEmail } from '@/lib/email';
import { headers } from 'next/headers';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function fetchLiveBtcPriceSafe(fallbackFromNews?: number | null): Promise<number | null> {
  const live = await getLiveBtcPrice();
  if (live) return live.price;
  return typeof fallbackFromNews === 'number' && fallbackFromNews > 0 ? fallbackFromNews : null;
}

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '10') || 10));
    const skip = Math.min(5000, Math.max(0, parseInt(searchParams.get('skip') || '0') || 0));
    const filter = String(searchParams.get('filter') || 'ALL').toUpperCase();
    // "Load more" requests only need the next page of alerts, not the charts and statistics again.
    const pageOnly = searchParams.get('pageOnly') === '1';

    await connectToDatabase();
    const userId = (session.user as any).id;
    const user = await User.findById(userId).select('-password');
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const db = mongoose.connection.db;
    if (!db) throw new Error('Database unavailable');

    const hasVerifiedPhone = Boolean(user.phone && user.phoneVerified);
    const prefs = mergeNotificationPreferences(user.notificationPreferences, hasVerifiedPhone);

    const [adminConfig, pipelineRuntime, recentNews] = await Promise.all([
      db.collection('adminconfig').findOne({ _id: 'configuration' as any }),
      db.collection('pipelinestats').findOne({ _id: 'admin_runtime' as any }),
      db
        .collection('news')
        .find({})
        .sort({ published_at: -1, scraped_at: -1, createdAt: -1 })
        .limit(60)
        .toArray(),
    ]);

    const highThreshold =
      typeof adminConfig?.highImpactThresholdPct === 'number'
        ? adminConfig.highImpactThresholdPct
        : 2.0;
    const mediumThreshold =
      typeof adminConfig?.mediumImpactThresholdPct === 'number'
        ? adminConfig.mediumImpactThresholdPct
        : 0.5;

    // 1. Materialize AlertNotification documents for new articles if not yet created for this user
    const existingAlerts = await AlertNotification.find({ userId })
      .select('articleId')
      .lean();
    const existingArticleIds = new Set(
      existingAlerts.map((a: any) => String(a.articleId || ''))
    );

    const inQuietHours = isWithinQuietHours(prefs.quietHours);
    const newAlertsToInsert: any[] = [];

    for (const article of recentNews) {
      const artId = String(article._id);
      if (existingArticleIds.has(artId)) continue;

      const confidencePct = predictionConfidence(article as { direction_probabilities?: Record<string, unknown>; score?: unknown });
      // Watchlist keywords always alert, regardless of confidence / impact / topic filters.
      const watchHit = matchWatchKeyword(String(article.title || ''), prefs.watchKeywords);
      if (!watchHit && confidencePct < prefs.minConfidence) continue;

      const impactTier = classifyImpactTier(
        article.impact,
        article.estimated_price_change_pct,
        highThreshold,
        mediumThreshold
      );

      // Respect user impact-level toggles
      if (!watchHit && impactTier === 'HIGH IMPACT' && !prefs.impactLevels.high) continue;
      if (!watchHit && impactTier === 'MEDIUM IMPACT' && !prefs.impactLevels.medium) continue;
      if (!watchHit && impactTier === 'LOW IMPACT' && !prefs.impactLevels.low) continue;

      const topic = detectArticleTopic(
        article.title || '',
        Array.isArray(article.entities) ? article.entities : []
      );
      if (
        !watchHit &&
        prefs.monitoredTopics.length > 0 &&
        !prefs.monitoredTopics.some((t) => t.toLowerCase() === topic.toLowerCase()) &&
        topic !== 'Bitcoin'
      ) {
        continue;
      }

      const isUrgent = Boolean(article.urgency) || impactTier === 'HIGH IMPACT';
      const priority =
        impactTier === 'HIGH IMPACT' && article.urgency
          ? 'CRITICAL'
          : impactTier === 'HIGH IMPACT'
          ? 'HIGH'
          : impactTier === 'MEDIUM IMPACT'
          ? 'MEDIUM'
          : 'LOW';

      let deliveryMode: 'immediate' | 'batched' | 'quiet_queued' = 'immediate';
      if (inQuietHours && !(isUrgent && prefs.quietHours.allowCriticalOverride)) {
        deliveryMode = 'quiet_queued';
      } else if (
        prefs.batchingMode === 'hourly_digest' ||
        prefs.batchingMode === 'daily_digest'
      ) {
        deliveryMode = 'batched';
      } else if (
        prefs.batchingMode === 'immediate_high_batch_rest' &&
        impactTier !== 'HIGH IMPACT'
      ) {
        deliveryMode = 'batched';
      }

      // Alerts created here are in-app only; the pipeline (Render) delivers
      // push / e-mail / WhatsApp Channel and digests, and records each channel
      // in channelsDispatched only after it was actually delivered.
      const channelsDispatched: string[] = ['in_app'];

      const alertPayload = {
        userId,
        articleId: artId,
        title: article.title || 'Market Signal Detected',
        source: article.source || 'FinTrack Wire',
        link: article.link || '',
        sentiment: (article.sentiment || 'NEUTRAL').toUpperCase(),
        confidence: confidencePct,
        predictedDirection: (article.predicted_direction || 'NEUTRAL').toUpperCase(),
        estimatedPriceChangePct: article.estimated_price_change_pct || '0.00%',
        impactLevel: impactTier,
        priority,
        topic,
        watchKeyword: watchHit || '',
        channelsDispatched,
        deliveryMode,
        digestSent: deliveryMode === 'immediate',
        isRead: false,
        isDismissed: false,
        priceAtAlert: article.price_at_news || null,
        // Similarity with the closest real past headline (relevance filter); empty when there is no confident match.
        historicalSimilarity:
          typeof article.matched_past_event?.similarity === 'number'
            ? `${Math.round(article.matched_past_event.similarity * 100)}% similar to "${String(article.matched_past_event.title || '').slice(0, 120)}" (${article.matched_past_event.date || ''}, BTC ${article.matched_past_event.btc_move_3h_pct > 0 ? '+' : ''}${article.matched_past_event.btc_move_3h_pct}% in 3h)`
            : article.historical_pattern_similarity || '',
        whatsappMessage: formatWhatsAppPredictionMessage(
          {
            title: article.title || 'Market Signal Detected',
            source: article.source,
            sentiment: article.sentiment,
            confidence: confidencePct,
            predictedDirection: article.predicted_direction,
            estimatedPriceChangePct: article.estimated_price_change_pct,
            impactLevel: impactTier,
            link: article.link,
            priceAtAlert: article.price_at_news,
          },
          prefs.contentConfig
        ),
        publishedAt: article.published_at || article.scraped_at || article.createdAt || new Date(),
      };

      newAlertsToInsert.push(alertPayload);
    }

    if (newAlertsToInsert.length > 0) {
      await AlertNotification.insertMany(newAlertsToInsert, { ordered: false }).catch(() => {});
    }

    // 2. Fetch one page of the user's active (non-dismissed) alerts for the selected filter
    const listQuery: Record<string, unknown> = { userId, isDismissed: false };
    if (filter === 'HIGH IMPACT' || filter === 'MEDIUM IMPACT') listQuery.impactLevel = filter;
    else if (filter === 'BATCHED') listQuery.deliveryMode = 'batched';
    const [alerts, filteredTotal] = await Promise.all([
      AlertNotification.find(listQuery).sort({ publishedAt: -1, createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
      AlertNotification.countDocuments(listQuery),
    ]);
    const page = {
      skip,
      limit,
      filter,
      returned: alerts.length,
      total: filteredTotal,
      hasMore: skip + alerts.length < filteredTotal,
    };
    if (pageOnly) {
      return NextResponse.json(
        { success: true, alerts: alerts.map((a: any) => ({ ...a, _id: String(a._id) })), page },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const activeAlertsCount = await AlertNotification.countDocuments({ userId, isDismissed: false });

    const unreadCount = await AlertNotification.countDocuments({
      userId,
      isDismissed: false,
      isRead: false,
    });
    const highImpactActiveCount = await AlertNotification.countDocuments({
      userId,
      isDismissed: false,
      impactLevel: 'HIGH IMPACT',
    });
    const batchedQueueCount = await AlertNotification.countDocuments({
      userId,
      isDismissed: false,
      deliveryMode: 'batched',
      digestSent: false,
    });

    // 3. Category breakdown from the real articles in the live feed (no default or invented values):
    //    share of articles per topic, mean |predicted 3h move| and how many were predicted up / down.
    const categoryBuckets: Record<string, { count: number; moves: number[]; up: number; down: number }> = {};
    for (const name of ['Regulation', 'Adoption', 'Market', 'Technology', 'Macro Econ']) {
      categoryBuckets[name] = { count: 0, moves: [], up: 0, down: 0 };
    }

    let bullishCount = 0;
    let bearishCount = 0;
    let confidenceSum = 0;
    let confidenceItems = 0;

    for (const art of recentNews) {
      const topic = detectArticleTopic(art.title || '', art.entities || []);
      const mappedKey = topic === 'Bitcoin' || topic === 'Security' ? 'Market' : topic;
      const bucket = categoryBuckets[mappedKey] || categoryBuckets.Market;
      bucket.count += 1;
      const move = parseFloat(String(art.estimated_price_change_pct ?? '').replace('%', '').replace('+', ''));
      if (Number.isFinite(move)) bucket.moves.push(Math.abs(move));
      const dir = String(art.predicted_direction || '').toUpperCase();
      if (dir === 'BULLISH') bucket.up += 1;
      if (dir === 'BEARISH') bucket.down += 1;
      const sent = String(art.sentiment || '').toUpperCase();
      if (sent === 'POSITIVE') bullishCount += 1;
      else if (sent === 'NEGATIVE') bearishCount += 1;
      const rawScore = typeof art.score === 'number' ? art.score : parseFloat(String(art.score || '0'));
      if (rawScore > 0) {
        confidenceSum += rawScore > 1 ? rawScore : rawScore * 100;
        confidenceItems += 1;
      }
    }

    const totalArticles = recentNews.length;
    const categoryImpacts = Object.entries(categoryBuckets).map(([name, stat]) => {
      const avgMove = stat.moves.length ? stat.moves.reduce((x, y) => x + y, 0) / stat.moves.length : null;
      const net = stat.up > stat.down ? 'BULLISH' : stat.down > stat.up ? 'BEARISH' : stat.count ? 'NEUTRAL' : null;
      return {
        name,
        articles: stat.count,
        sharePct: totalArticles ? Math.round((stat.count / totalArticles) * 100) : 0,
        avgMovePct: avgMove === null ? null : Math.round(avgMove * 100) / 100,
        predictedUp: stat.up,
        predictedDown: stat.down,
        netDirection: net,
      };
    });

    // 4. Live BTC Price & Prediction Trajectory Series
    const newsPrice = Number(
      recentNews.find((n: any) => typeof n.price_at_news === 'number' && n.price_at_news > 0)?.price_at_news
    );
    const liveBtcPrice = (await fetchLiveBtcPriceSafe(Number.isFinite(newsPrice) ? newsPrice : null)) ?? 0;
    // Market outlook per horizon = confidence-weighted mean of the model's own signed 3h estimates
    // published in that window (live feed + verified history). No fixed multipliers or defaults:
    // a horizon without predictions returns null.
    const parsePct = (v: unknown, dir?: string): number | null => {
      if (dir === 'NEUTRAL') return 0;
      const n = parseFloat(String(v ?? '').replace('%', ''));
      if (!Number.isFinite(n)) return null;
      return dir === 'BEARISH' ? -Math.abs(n) : dir === 'BULLISH' ? Math.abs(n) : n;
    };
    const signals: Array<{ t: number; pct: number; w: number; id: string }> = [];
    for (const n of recentNews as any[]) {
      const pct = parsePct(n.estimated_price_change_pct, n.predicted_direction);
      if (pct === null || !n.predicted_direction) continue;
      const probs = Object.values(n.direction_probabilities || {}).filter((v): v is number => typeof v === 'number');
      const conf = probs.length ? Math.max(...probs) : 0.5;
      signals.push({ t: new Date(n.published_at || n.scraped_at || Date.now()).getTime(), pct, w: conf <= 1 ? conf : conf / 100, id: String(n._id) });
    }
    const seen = new Set(signals.map((s) => s.id));
    const history = await db
      .collection('prediction_outcomes')
      .find({ publishedAt: { $gte: new Date(Date.now() - 7 * 86400000) } }, { projection: { articleId: 1, estimatedChangePct: 1, predicted: 1, confidence: 1, publishedAt: 1 } })
      .limit(5000)
      .toArray();
    for (const o of history as any[]) {
      if (seen.has(String(o.articleId))) continue;
      const pct = parsePct(o.estimatedChangePct, o.predicted);
      if (pct === null || !o.predicted) continue;
      signals.push({ t: new Date(o.publishedAt).getTime(), pct, w: typeof o.confidence === 'number' ? o.confidence / 100 : 0.5, id: String(o.articleId) });
    }
    const outlook = (hours: number): number | null => {
      const since = Date.now() - hours * 3600000;
      const rows = signals.filter((s) => s.t >= since);
      const wsum = rows.reduce((a, s) => a + s.w, 0);
      return rows.length && wsum > 0 ? Math.round((rows.reduce((a, s) => a + s.pct * s.w, 0) / wsum) * 1000) / 1000 : null;
    };
    const move24 = outlook(24);
    const move48 = outlook(48);
    const move7d = outlook(24 * 7);

    const avgConfidence =
      confidenceItems > 0 ? Math.round(confidenceSum / confidenceItems) : 0;

    const pNow = Math.round(liveBtcPrice);
    const target = (m: number | null) => (m === null || !pNow ? null : Math.round(pNow * (1 + m / 100)));
    const step24 = target(move24);
    const step48 = target(move48);
    const step7d = target(move7d);
    const path = (end: number | null, labels: string[]) =>
      end === null ? [] : labels.map((time, i) => ({ time, price: Math.round(pNow + ((end - pNow) * i) / (labels.length - 1)) }));

    const predictionSeries = {
      '24h': path(step24, ['Now', '6h', '12h', '18h', '24h']),
      '48h': path(step48, ['Now', '12h', '24h', '36h', '48h']),
      '7d': path(step7d, ['Now', '2d', '3d', '5d', '7d']),
    };
    const latestMoveSign = move24;

    const avgResponseSec = pipelineRuntime?.durationMs
      ? `${(pipelineRuntime.durationMs / 1000).toFixed(1)}s`
      : 'n/a';

    const overallSentiment =
      bullishCount > bearishCount
        ? 'Bullish'
        : bearishCount > bullishCount
        ? 'Bearish'
        : 'Neutral';

    return NextResponse.json(
      {
        success: true,
        alerts: alerts.map((a: any) => ({ ...a, _id: String(a._id) })),
        stats: {
          liveBtcPrice: pNow,
          prediction24hPct: latestMoveSign === null ? null : `${latestMoveSign >= 0 ? '+' : ''}${latestMoveSign.toFixed(2)}%`,
          prediction48hPct: move48 === null ? null : `${move48 >= 0 ? '+' : ''}${move48.toFixed(2)}%`,
          prediction7dPct: move7d === null ? null : `${move7d >= 0 ? '+' : ''}${move7d.toFixed(2)}%`,
          outlookSignals: signals.length,
          targetPrice24h: step24,
          targetPrice48h: step48,
          targetPrice7d: step7d,
          avgConfidence,
          activeAlertsCount,
          highImpactActiveCount,
          unreadCount,
          batchedQueueCount,
          avgResponseSec,
          overallSentiment,
        },
        categoryImpacts,
        categoryArticles: totalArticles,
        predictionSeries,
        page,
        preferences: prefs,
        whatsappStatus: {
          phone: user.phone || '',
          phoneVerified: hasVerifiedPhone,
          whatsappOptIn: Boolean(user.whatsappOptIn),
          channelEnabled: adminConfig?.whatsappChannelEnabled ?? true,
          channelName: adminConfig?.whatsappChannelName || 'FinTrack Official BTC Signals',
          channelUrl: getWhatsAppChannelInfo(adminConfig).url,
          autoPostReady: getWhatsAppChannelInfo(adminConfig).autoPostReady,
          phoneVerificationMethod:
            user.phoneVerificationMethod || (hasVerifiedPhone ? 'format_only' : ''),
        },
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Fetch alerts error:', error);
    return NextResponse.json({ error: 'Failed to load alerts' }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { action, alertId } = body;
    const userId = (session.user as any).id;

    await connectToDatabase();

    if (action === 'dismiss' && alertId) {
      await AlertNotification.updateOne(
        { _id: alertId, userId },
        { $set: { isDismissed: true, isRead: true } }
      );
    } else if (action === 'markRead' && alertId) {
      await AlertNotification.updateOne(
        { _id: alertId, userId },
        { $set: { isRead: true } }
      );
    } else if (action === 'markAllRead') {
      await AlertNotification.updateMany(
        { userId, isDismissed: false },
        { $set: { isRead: true } }
      );
    } else if (action === 'restoreAll') {
      await AlertNotification.updateMany(
        { userId },
        { $set: { isDismissed: false } }
      );
    } else {
      return NextResponse.json({ error: 'Invalid alert action' }, { status: 400 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Alert update error:', error);
    return NextResponse.json({ error: 'Failed to update alert' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { action, channel } = body;
    const userId = (session.user as any).id;

    await connectToDatabase();
    const user = await User.findById(userId).select('-password');
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const hasVerifiedPhone = Boolean(user.phone && user.phoneVerified);
    const prefs = mergeNotificationPreferences(user.notificationPreferences, hasVerifiedPhone);
    const db = mongoose.connection.db;
    const adminConfig = db
      ? await db.collection('adminconfig').findOne({ _id: 'configuration' as any })
      : null;

    if (action === 'trigger_digest') {
      const queuedAlerts = await AlertNotification.find({
        userId,
        isDismissed: false,
        deliveryMode: 'batched',
        digestSent: false,
      })
        .sort({ publishedAt: -1 })
        .limit(15)
        .lean();

      if (queuedAlerts.length === 0) {
        return NextResponse.json({
          success: true,
          dispatchedCount: 0,
          message: 'No pending batched alerts in digest queue.',
        });
      }

      let emailDispatched = false;
      if (prefs.channels.email && user.email) {
        try {
          await sendNewsAlertEmail(
            user.email,
            queuedAlerts.map((a: any) => ({
              title: a.title,
              source: a.source,
              link: a.link,
              sentiment: a.sentiment,
              confidence: a.confidence,
              predictedDirection: a.predictedDirection,
              estimatedPriceChangePct: a.estimatedPriceChangePct,
              impactLevel: a.impactLevel,
            })),
            prefs.contentConfig,
            `FinTrack Batched Digest: ${queuedAlerts.length} Market Signals`
          );
          emailDispatched = true;
        } catch (mailErr) {
          console.warn('Digest SMTP notice:', mailErr);
        }
      }

      await AlertNotification.updateMany(
        { _id: { $in: queuedAlerts.map((a: any) => a._id) } },
        { $set: { digestSent: true } }
      );

      try {
        const headerList = await headers();
        const ip = headerList.get('x-forwarded-for') || 'Unknown IP';
        await ActivityLog.create({
          userId: user._id,
          action: `Dispatched batched digest (${queuedAlerts.length} alerts)`,
          status: 'Success',
          type: 'success',
          ip,
        });
      } catch {}

      return NextResponse.json({
        success: true,
        dispatchedCount: queuedAlerts.length,
        emailDispatched,
        message: emailDispatched
          ? `Batched digest (${queuedAlerts.length} signals) emailed to ${user.email}.`
          : `Batched digest (${queuedAlerts.length} signals) processed in dashboard queue.`,
      });
    }

    if (action === 'send_test') {
      const sampleAlert = {
        title: 'Test Signal: Bitcoin Institutional ETF Inflows Surge Above $450M',
        source: 'FinTrack Simulation',
        sentiment: 'POSITIVE',
        confidence: 89,
        predictedDirection: 'BULLISH',
        estimatedPriceChangePct: '+2.45%',
        impactLevel: 'HIGH IMPACT' as const,
        link: 'https://fin-track-nine-sigma.vercel.app/dashboard/alerts',
        priceAtAlert: await fetchLiveBtcPriceSafe(),
      };

      if (channel === 'web_push') {
        const subs = userPushSubscriptions(user);
        if (!webPushConfigured()) {
          return NextResponse.json(
            { error: 'Server Web Push is not configured (set NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT).' },
            { status: 503 }
          );
        }
        if (subs.length === 0) {
          return NextResponse.json(
            { error: 'No browser is subscribed yet. Turn on Web Push in this browser first.' },
            { status: 400 }
          );
        }
        const r = await sendWebPush(subs, {
          title: 'FinTrack Test Alert — HIGH IMPACT',
          body: `${sampleAlert.title} (${sampleAlert.predictedDirection} ${sampleAlert.estimatedPriceChangePct})`,
          url: '/dashboard/alerts',
          tag: 'fintrack-test',
        });
        if (r.expired.length) {
          await User.updateOne(
            { _id: user._id },
            { $pull: { pushSubscriptions: { endpoint: { $in: r.expired } } } }
          );
        }
        return NextResponse.json(
          {
            success: r.delivered > 0,
            delivered: r.delivered,
            message: r.delivered
              ? `Server push delivered to ${r.delivered} device(s).`
              : `Push not delivered: ${r.errors[0] || 'subscription expired — re-enable Web Push'}`,
          },
          { status: r.delivered ? 200 : 502 }
        );
      }

      if (channel === 'whatsapp') {
        if (!hasVerifiedPhone) {
          return NextResponse.json(
            {
              error:
                'Cannot send WhatsApp test: Please add and verify a legitimate WhatsApp phone number first.',
              code: 'PHONE_REQUIRED_FOR_WHATSAPP',
            },
            { status: 403 }
          );
        }

        const formattedMsg = formatWhatsAppPredictionMessage(sampleAlert, prefs.contentConfig);
        const channelInfo = getWhatsAppChannelInfo(adminConfig);
        const isAdmin = (session.user as any).role === 'admin';

        // Only administrators may publish into the official broadcast channel;
        // regular users get the exact formatted preview of what the channel posts.
        if (!isAdmin) {
          return NextResponse.json({
            success: true,
            delivered: false,
            previewMessage: formattedMsg,
            channelUrl: channelInfo.url,
            message: channelInfo.url
              ? 'Preview of a FinTrack channel signal. Follow the channel to receive these automatically.'
              : 'Preview generated. The administrator has not published the channel link yet.',
          });
        }

        let delivered = false;
        let deliveryError: string | undefined;
        if (whatsappChannelConfigured()) {
          const r = await postToWhatsAppChannel(`🧪 TEST SIGNAL

${formattedMsg}`);
          delivered = r.sent;
          deliveryError = r.error;
        } else if (adminConfig?.whatsappWebhookUrl) {
          delivered = await dispatchWhatsAppWebhook(adminConfig.whatsappWebhookUrl, {
            message: formattedMsg,
            title: sampleAlert.title,
            impactLevel: sampleAlert.impactLevel,
            estimatedPriceChangePct: sampleAlert.estimatedPriceChangePct,
          });
        } else {
          deliveryError = 'No WhatsApp provider configured (set WHAPI_TOKEN and WHATSAPP_CHANNEL_ID).';
        }

        if (db) {
          await db.collection('whatsapp_broadcasts').insertOne({
            title: sampleAlert.title,
            message: formattedMsg,
            channelName: channelInfo.name,
            channelUrl: channelInfo.url || '',
            triggeredBy: user.email,
            isTest: true,
            webhookDelivered: delivered,
            deliveryError: deliveryError || null,
            createdAt: new Date(),
          });
        }

        return NextResponse.json({
          success: true,
          delivered,
          webhookDelivered: delivered,
          previewMessage: formattedMsg,
          channelUrl: channelInfo.url,
          message: delivered
            ? 'Test signal posted to the WhatsApp channel.'
            : `Test signal not delivered: ${deliveryError || 'provider rejected the message'}`,
        }, { status: delivered ? 200 : 502 });
      }

      if (channel === 'email') {
        await sendNewsAlertEmail(
          user.email,
          [sampleAlert],
          prefs.contentConfig,
          'FinTrack Test Alert: High-Impact Bitcoin Signal'
        );
        return NextResponse.json({
          success: true,
          message: `Test alert email dispatched to ${user.email}.`,
        });
      }

      return NextResponse.json({
        success: true,
        sampleAlert,
        message: 'Test alert payload generated.',
      });
    }

    return NextResponse.json({ error: 'Unsupported action' }, { status: 400 });
  } catch (error: any) {
    console.error('Alerts POST action error:', error);
    return NextResponse.json(
      { error: error?.message || 'Failed to process alert action' },
      { status: 500 }
    );
  }
}
