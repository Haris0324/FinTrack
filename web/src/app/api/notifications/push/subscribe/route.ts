import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import ActivityLog from '@/models/ActivityLog';
import { mergeNotificationPreferences } from '@/lib/notifications';
import { headers } from 'next/headers';
import { isRealPushSubscription, userPushSubscriptions, webPushConfigured } from '@/lib/web-push-server';

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { subscription, permission } = body;

    await connectToDatabase();
    const user = await User.findById((session.user as any).id);
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Keep every real browser subscription (multi-device); drop it when the
    // user turns push off. Legacy single field kept for older code paths.
    const existing: any[] = Array.isArray(user.pushSubscriptions) ? user.pushSubscriptions : [];
    if (isRealPushSubscription(subscription)) {
      const others = existing.filter((s) => s?.endpoint !== subscription.endpoint);
      user.pushSubscriptions = [...others, { ...subscription, addedAt: new Date().toISOString() }].slice(-10);
      user.pushSubscription = subscription;
    } else if (body.unsubscribeEndpoint) {
      user.pushSubscriptions = existing.filter((s) => s?.endpoint !== body.unsubscribeEndpoint);
      if (user.pushSubscription?.endpoint === body.unsubscribeEndpoint) user.pushSubscription = null;
    } else if (!user.pushSubscription || !isRealPushSubscription(user.pushSubscription)) {
      user.pushSubscription = {
        browserGranted: permission === 'granted',
        updatedAt: new Date().toISOString(),
      };
    }
    user.markModified('pushSubscriptions');

    const hasVerifiedPhone = Boolean(user.phone && user.phoneVerified);
    const merged = mergeNotificationPreferences(user.notificationPreferences, hasVerifiedPhone);
    if (permission === 'granted' && !body.unsubscribeEndpoint) {
      merged.channels.webPush = true;
    } else if (permission === 'denied' || body.disable === true) {
      merged.channels.webPush = false;
    }
    user.notificationPreferences = merged;
    await user.save();

    try {
      const headerList = await headers();
      const ip = headerList.get('x-forwarded-for') || 'Unknown IP';
      await ActivityLog.create({
        userId: user._id,
        action: `Web Push notifications ${permission === 'granted' ? 'enabled' : 'updated'}`,
        status: 'Success',
        type: 'success',
        ip,
      });
    } catch {}

    return NextResponse.json({
      success: true,
      webPushEnabled: merged.channels.webPush,
      serverPushReady: webPushConfigured() && userPushSubscriptions(user).length > 0,
      devices: userPushSubscriptions(user).length,
    });
  } catch (error) {
    console.error('Push subscription error:', error);
    return NextResponse.json({ error: 'Failed to update push subscription' }, { status: 500 });
  }
}
