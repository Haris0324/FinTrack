import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import mongoose from 'mongoose';
import { authOptions } from '@/lib/auth-options';
import { hasTrustedAdminOrigin, isCurrentAdmin } from '@/lib/admin-auth';
import connectToDatabase from '@/lib/mongoose';
import Announcement from '@/models/Announcement';
import AlertNotification from '@/models/AlertNotification';
import ActivityLog from '@/models/ActivityLog';
import { sendWebPush, userPushSubscriptions } from '@/lib/web-push-server';
import { postToWhatsAppChannel, whatsappChannelConfigured } from '@/lib/whatsapp-provider';
import { sendAnnouncementEmail } from '@/lib/email';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!(await isCurrentAdmin(session))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  await connectToDatabase();
  const items = await Announcement.find().sort({ createdAt: -1 }).limit(30).lean();
  return NextResponse.json({ success: true, items: items.map((i: any) => ({ ...i, _id: String(i._id) })) });
}

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!(await isCurrentAdmin(session))) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (!hasTrustedAdminOrigin(req)) return NextResponse.json({ error: 'Untrusted request origin' }, { status: 403 });
  const body = await req.json().catch(() => ({}));
  const title = String(body?.title || '').trim().slice(0, 120);
  const text = String(body?.body || '').trim().slice(0, 1000);
  const severity = ['info', 'warning', 'critical'].includes(body?.severity) ? body.severity : 'info';
  const channels: string[] = Array.isArray(body?.channels)
    ? body.channels.filter((c: unknown) => ['push', 'email', 'whatsapp'].includes(String(c)))
    : [];
  if (title.length < 3 || text.length < 3) return NextResponse.json({ error: 'Title and message are required.' }, { status: 400 });

  await connectToDatabase();
  const db = mongoose.connection.db;
  if (!db) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 });

  const ann = await Announcement.create({ title, body: text, severity, channels: ['in_app', ...channels], createdBy: session?.user?.email || '' });

  // Critical announcements reach everyone; others respect the "System Updates" toggle.
  const filter: Record<string, unknown> = { isActive: { $ne: false } };
  if (severity !== 'critical') filter['notificationPreferences.channels.systemUpdates'] = { $ne: false };
  const users = await db.collection('users').find(filter, { projection: { email: 1, isVerified: 1, pushSubscription: 1, pushSubscriptions: 1, notificationPreferences: 1 } }).toArray();

  const now = new Date();
  const key = `announcement:${ann._id}`;
  if (users.length) {
    await AlertNotification.insertMany(
      users.map((u: any) => ({
        userId: u._id,
        articleId: key,
        title: `📣 ${title} — ${text.slice(0, 180)}`,
        source: 'FinTrack Admin',
        confidence: 100,
        sentiment: 'NEUTRAL',
        predictedDirection: 'NEUTRAL',
        estimatedPriceChangePct: '0.00%',
        impactLevel: severity === 'critical' ? 'HIGH IMPACT' : severity === 'warning' ? 'MEDIUM IMPACT' : 'LOW IMPACT',
        priority: severity === 'critical' ? 'CRITICAL' : severity === 'warning' ? 'HIGH' : 'LOW',
        topic: 'Announcement',
        channelsDispatched: ['in_app'],
        deliveryMode: 'immediate',
        digestSent: true,
        publishedAt: now,
      })),
      { ordered: false }
    );
  }

  let pushCount = 0;
  let emailCount = 0;
  const emailReady = Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS);
  await Promise.all(
    users.map(async (u: any) => {
      const userChannels = u.notificationPreferences?.channels || {};
      const delivered: string[] = [];
      if (channels.includes('push') && userChannels.webPush !== false) {
        const subs = userPushSubscriptions(u);
        if (subs.length) {
          const r = await sendWebPush(subs, { title: `FinTrack: ${title}`, body: text, url: '/dashboard/alerts', tag: key });
          if (r.delivered) {
            pushCount += 1;
            delivered.push('web_push');
          }
          if (r.expired.length) await db.collection('users').updateOne({ _id: u._id }, { $pull: { pushSubscriptions: { endpoint: { $in: r.expired } } } as any });
        }
      }
      if (channels.includes('email') && emailReady && u.email && u.isVerified !== false && userChannels.email !== false) {
        try {
          await sendAnnouncementEmail(u.email, title, text);
          emailCount += 1;
          delivered.push('email');
        } catch {}
      }
      if (delivered.length) await AlertNotification.updateOne({ userId: u._id, articleId: key }, { $addToSet: { channelsDispatched: { $each: delivered } } });
    })
  );

  let whatsapp = false;
  if (channels.includes('whatsapp') && whatsappChannelConfigured()) {
    whatsapp = (await postToWhatsAppChannel(`📣 *${title}*\n\n${text}`)).sent;
  }

  ann.stats = { recipients: users.length, push: pushCount, email: emailCount, whatsapp };
  await ann.save();
  try {
    await ActivityLog.create({ userId: (session?.user as any)?.id, action: `Announcement sent: ${title} (${users.length} users)`, status: 'Success', type: 'success', ip: req.headers.get('x-forwarded-for') || 'Unknown IP' });
  } catch {}

  return NextResponse.json({
    success: true,
    message: `Announcement delivered in-app to ${users.length} user(s); push ${pushCount}, e-mail ${emailCount}${channels.includes('whatsapp') ? `, WhatsApp channel ${whatsapp ? 'posted' : 'not posted (provider not configured)'}` : ''}.`,
    announcement: { ...ann.toObject(), _id: String(ann._id) },
  });
}
