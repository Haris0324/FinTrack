import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import ActivityLog from '@/models/ActivityLog';
import { mergeNotificationPreferences } from '@/lib/notifications';
import { headers } from 'next/headers';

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

    user.pushSubscription = subscription || {
      browserGranted: permission === 'granted',
      updatedAt: new Date().toISOString(),
    };

    const hasVerifiedPhone = Boolean(user.phone && user.phoneVerified);
    const merged = mergeNotificationPreferences(user.notificationPreferences, hasVerifiedPhone);
    if (permission === 'granted') {
      merged.channels.webPush = true;
    } else if (permission === 'denied') {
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
    });
  } catch (error) {
    console.error('Push subscription error:', error);
    return NextResponse.json({ error: 'Failed to update push subscription' }, { status: 500 });
  }
}
