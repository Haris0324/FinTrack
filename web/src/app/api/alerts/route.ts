import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import AlertNotification from '@/models/AlertNotification';
import ActivityLog from '@/models/ActivityLog';
import mongoose from 'mongoose';
import {
  classifyImpactTier,
  detectArticleTopic,
  dispatchWhatsAppWebhook,
  formatWhatsAppPredictionMessage,
  isWithinQuietHours,
  mergeNotificationPreferences,
} from '@/lib/notifications';
import { sendNewsAlertEmail } from '@/lib/email';
import { headers } from 'next/headers';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function fetchLiveBtcPriceSafe(): Promise<number> {
  try {
    const res = await fetch('https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT', {
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.price) return parseFloat(data.price);
    }
  } catch {}
  return 84500;
}

export async function GET(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '30')));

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

    for (const article of recentNews.slice(0, 30)) {
      const artId = String(article._id);
      if (existingArticleIds.has(artId)) continue;

      const rawScore =
        typeof article.score === 'number'
          ? article.score
          : parseFloat(String(article.score || '0.80'));
      const confidencePct = Math.round(rawScore > 1 ? rawScore : rawScore * 100);
      if (confidencePct < prefs.minConfidence) continue;

      const impactTier = classifyImpactTier(
        article.impact,
        article.estimated_price_change_pct,
        highThreshold,
        mediumThreshold
      );

      // Respect user impact-level toggles
      if (impactTier === 'HIGH IMPACT' && !prefs.impactLevels.high) continue;
      if (impactTier === 'MEDIUM IMPACT' && !prefs.impactLevels.medium) continue;
      if (impactTier === 'LOW IMPACT' && !prefs.impactLevels.low) continue;

      const topic = detectArticleTopic(
        article.title || '',
        Array.isArray(article.entities) ? article.entities : []
      );
      if (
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

      const channelsDispatched: string[] = [];
      if (prefs.channels.webPush) channelsDispatched.push('web_push');
      if (prefs.channels.email) channelsDispatched.push('email');
      if (prefs.channels.whatsapp && hasVerifiedPhone && impactTier === 'HIGH IMPACT') {
        channelsDispatched.push('whatsapp');
      }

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
        channelsDispatched,
        deliveryMode,
        digestSent: deliveryMode === 'immediate',
        isRead: false,
        isDismissed: false,
        priceAtAlert: article.price_at_news || null,
        historicalSimilarity: article.historical_pattern_similarity || '82.0%',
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

    // 2. Fetch user's active & non-dismissed alerts
    const alerts = await AlertNotification.find({ userId, isDismissed: false })
      .sort({ publishedAt: -1, createdAt: -1 })
      .limit(limit)
      .lean();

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

    // 3. Compute dynamic Category Impact Breakdown from real news articles
    const categoryBuckets: Record<string, { count: number; totalMove: number; bullish: number }> = {
      Regulation: { count: 0, totalMove: 0, bullish: 0 },
      Adoption: { count: 0, totalMove: 0, bullish: 0 },
      Market: { count: 0, totalMove: 0, bullish: 0 },
      Technology: { count: 0, totalMove: 0, bullish: 0 },
      'Macro Econ': { count: 0, totalMove: 0, bullish: 0 },
    };

    let bullishCount = 0;
    let bearishCount = 0;
    let confidenceSum = 0;
    let confidenceItems = 0;

    for (const art of recentNews) {
      const topic = detectArticleTopic(art.title || '', art.entities || []);
      const mappedKey = topic === 'Bitcoin' || topic === 'Security' ? 'Market' : topic;
      const bucket = categoryBuckets[mappedKey] || categoryBuckets.Market;
      const move = Math.abs(
        parseFloat(String(art.estimated_price_change_pct || '0').replace('%', '').replace('+', '')) || 0.8
      );
      bucket.count += 1;
      bucket.totalMove += move;
      const sent = String(art.sentiment || '').toUpperCase();
      if (sent === 'POSITIVE') {
        bucket.bullish += 1;
        bullishCount += 1;
      } else if (sent === 'NEGATIVE') {
        bearishCount += 1;
      }
      const rawScore = typeof art.score === 'number' ? art.score : parseFloat(String(art.score || '0'));
      if (rawScore > 0) {
        confidenceSum += rawScore > 1 ? rawScore : rawScore * 100;
        confidenceItems += 1;
      }
    }

    const categoryImpacts = Object.entries(categoryBuckets).map(([name, stat]) => {
      const score = stat.count > 0
        ? Math.min(96, Math.round(35 + (stat.totalMove / stat.count) * 18 + Math.min(25, stat.count * 2)))
        : 40;
      const netBull = stat.count > 0 && stat.bullish >= stat.count / 2;
      return {
        name,
        val: score,
        impact: `${netBull ? '+' : ''}${score}`,
        articles: stat.count,
      };
    });

    // 4. Live BTC Price & Prediction Trajectory Series
    const liveBtcPrice = await fetchLiveBtcPriceSafe();
    const latestPredArt =
      recentNews.find((n) => n.predicted_direction && n.estimated_price_change_pct) ||
      recentNews[0];
    const latestMoveFloat = latestPredArt
      ? parseFloat(
          String(latestPredArt.estimated_price_change_pct || '+1.25%').replace('%', '').replace('+', '')
        ) || 1.25
      : 1.25;
    const latestMoveSign =
      String(latestPredArt?.estimated_price_change_pct || '').startsWith('-') ||
      latestPredArt?.predicted_direction === 'BEARISH'
        ? -Math.abs(latestMoveFloat)
        : Math.abs(latestMoveFloat);

    const avgConfidence =
      confidenceItems > 0 ? Math.round(confidenceSum / confidenceItems) : 84;

    const pNow = Math.round(liveBtcPrice);
    const step24 = pNow * (1 + latestMoveSign / 100);
    const step48 = pNow * (1 + (latestMoveSign * 1.45) / 100);
    const step7d = pNow * (1 + (latestMoveSign * 2.15) / 100);

    const predictionSeries = {
      '24h': [
        { time: 'Now', price: pNow },
        { time: '1h', price: Math.round(pNow + (step24 - pNow) * 0.2) },
        { time: '4h', price: Math.round(pNow + (step24 - pNow) * 0.45) },
        { time: '12h', price: Math.round(pNow + (step24 - pNow) * 0.75) },
        { time: '24h', price: Math.round(step24) },
      ],
      '48h': [
        { time: 'Now', price: pNow },
        { time: '6h', price: Math.round(pNow + (step48 - pNow) * 0.25) },
        { time: '18h', price: Math.round(pNow + (step48 - pNow) * 0.55) },
        { time: '36h', price: Math.round(pNow + (step48 - pNow) * 0.82) },
        { time: '48h', price: Math.round(step48) },
      ],
      '7d': [
        { time: 'Now', price: pNow },
        { time: '1d', price: Math.round(step24) },
        { time: '3d', price: Math.round(pNow + (step7d - pNow) * 0.55) },
        { time: '5d', price: Math.round(pNow + (step7d - pNow) * 0.82) },
        { time: '7d', price: Math.round(step7d) },
      ],
    };

    const avgResponseSec = pipelineRuntime?.durationMs
      ? `${(pipelineRuntime.durationMs / 1000).toFixed(1)}s`
      : '2.1s';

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
          prediction24hPct: `${latestMoveSign >= 0 ? '+' : ''}${latestMoveSign.toFixed(2)}%`,
          targetPrice24h: Math.round(step24),
          targetPrice48h: Math.round(step48),
          targetPrice7d: Math.round(step7d),
          avgConfidence,
          activeAlertsCount: alerts.length,
          highImpactActiveCount,
          unreadCount,
          batchedQueueCount,
          avgResponseSec,
          overallSentiment,
        },
        categoryImpacts,
        predictionSeries,
        preferences: prefs,
        whatsappStatus: {
          phone: user.phone || '',
          phoneVerified: hasVerifiedPhone,
          whatsappOptIn: Boolean(user.whatsappOptIn),
          channelEnabled: adminConfig?.whatsappChannelEnabled ?? true,
          channelName: adminConfig?.whatsappChannelName || 'FinTrack Official BTC Signals',
          channelUrl:
            adminConfig?.whatsappChannelUrl ||
            process.env.NEXT_PUBLIC_WHATSAPP_CHANNEL_URL ||
            'https://whatsapp.com/channel/0029VbFinTrackSignals',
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
        const webhookDelivered = adminConfig?.whatsappWebhookUrl
          ? await dispatchWhatsAppWebhook(adminConfig.whatsappWebhookUrl, {
              message: formattedMsg,
              title: sampleAlert.title,
              impactLevel: sampleAlert.impactLevel,
              estimatedPriceChangePct: sampleAlert.estimatedPriceChangePct,
            })
          : false;

        if (db) {
          await db.collection('whatsapp_broadcasts').insertOne({
            title: sampleAlert.title,
            message: formattedMsg,
            channelName: adminConfig?.whatsappChannelName || 'FinTrack Official BTC Signals',
            channelUrl: adminConfig?.whatsappChannelUrl || '',
            triggeredBy: user.email,
            webhookDelivered,
            createdAt: new Date(),
          });
        }

        return NextResponse.json({
          success: true,
          webhookDelivered,
          previewMessage: formattedMsg,
          channelUrl:
            adminConfig?.whatsappChannelUrl ||
            process.env.NEXT_PUBLIC_WHATSAPP_CHANNEL_URL ||
            'https://whatsapp.com/channel/0029VbFinTrackSignals',
          message: webhookDelivered
            ? 'Autonomous WhatsApp Channel prediction broadcast dispatched!'
            : 'WhatsApp prediction broadcast queued & formatted for Official Channel.',
        });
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
