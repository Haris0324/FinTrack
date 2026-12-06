import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import ActivityLog from '@/models/ActivityLog';
import mongoose from 'mongoose';
import { mergeNotificationPreferences } from '@/lib/notifications';
import { headers } from 'next/headers';
import { resolveChannelUrl } from '@/lib/whatsapp-provider';

export async function POST() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await connectToDatabase();
    const user = await User.findById((session.user as any).id);
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    if (!user.phone || !user.phoneVerified) {
      return NextResponse.json(
        {
          error:
            'Access denied: Please add and verify your legitimate WhatsApp phone number before accessing the FinTrack WhatsApp Channel.',
          code: 'PHONE_REQUIRED_FOR_WHATSAPP',
        },
        { status: 403 }
      );
    }

    const db = mongoose.connection.db;
    const adminConfig = db
      ? await db.collection('adminconfig').findOne({ _id: 'configuration' as any })
      : null;

    if (adminConfig?.whatsappChannelEnabled === false) {
      return NextResponse.json(
        { error: 'The WhatsApp notification channel is currently paused by the system administrator.' },
        { status: 503 }
      );
    }

    const channelUrl = resolveChannelUrl(adminConfig?.whatsappChannelUrl);
    if (!channelUrl) {
      return NextResponse.json(
        {
          error:
            'The administrator has not published the FinTrack WhatsApp Channel link yet (Admin Panel → Alert settings → WhatsApp Channel URL).',
          code: 'CHANNEL_URL_NOT_CONFIGURED',
        },
        { status: 503 }
      );
    }
    const merged = mergeNotificationPreferences(user.notificationPreferences, true);
    merged.channels.whatsapp = true;

    user.whatsappOptIn = true;
    user.whatsappFollowedAt = new Date();
    user.notificationPreferences = merged;
    await user.save();

    const channelName = adminConfig?.whatsappChannelName || 'FinTrack Official BTC Signals';

    try {
      const headerList = await headers();
      const ip = headerList.get('x-forwarded-for') || 'Unknown IP';
      await ActivityLog.create({
        userId: user._id,
        action: `Joined ${channelName} WhatsApp Channel`,
        status: 'Success',
        type: 'success',
        ip,
      });
    } catch {}

    return NextResponse.json({
      success: true,
      message: `WhatsApp Channel enabled! Redirecting to ${channelName}.`,
      channelUrl,
      channelName,
      whatsappOptIn: true,
      followedAt: user.whatsappFollowedAt,
    });
  } catch (error) {
    console.error('WhatsApp channel subscribe error:', error);
    return NextResponse.json({ error: 'Failed to subscribe to WhatsApp channel' }, { status: 500 });
  }
}
