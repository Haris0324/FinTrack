import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import ActivityLog from '@/models/ActivityLog';
import mongoose from 'mongoose';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  mergeNotificationPreferences,
} from '@/lib/notifications';
import { headers } from 'next/headers';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await connectToDatabase();
    const user = await User.findById((session.user as any).id).select('-password');
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const db = mongoose.connection.db;
    const adminConfig = db
      ? await db.collection('adminconfig').findOne({ _id: 'configuration' as any })
      : null;

    const hasVerifiedPhone = Boolean(user.phone && user.phoneVerified);
    const preferences = mergeNotificationPreferences(
      user.notificationPreferences,
      hasVerifiedPhone
    );

    return NextResponse.json({
      success: true,
      preferences,
      phone: user.phone || '',
      phoneVerified: Boolean(user.phoneVerified),
      whatsappOptIn: Boolean(user.whatsappOptIn),
      whatsappFollowedAt: user.whatsappFollowedAt || null,
      pushRegistered: Boolean(user.pushSubscription),
      whatsappChannel: {
        enabled: adminConfig?.whatsappChannelEnabled ?? true,
        name: adminConfig?.whatsappChannelName || 'FinTrack Official BTC Signals',
        url:
          adminConfig?.whatsappChannelUrl ||
          process.env.NEXT_PUBLIC_WHATSAPP_CHANNEL_URL ||
          'https://whatsapp.com/channel/0029VbFinTrackSignals',
      },
    });
  } catch (error) {
    console.error('Fetch notification preferences error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    await connectToDatabase();
    const user = await User.findById((session.user as any).id);
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const hasVerifiedPhone = Boolean(user.phone && user.phoneVerified);

    if (body.action === 'reset') {
      user.notificationPreferences = { ...DEFAULT_NOTIFICATION_PREFERENCES };
      if (!hasVerifiedPhone) {
        user.notificationPreferences.channels.whatsapp = false;
      }
      await user.save();

      return NextResponse.json({
        success: true,
        message: 'Notification preferences reset to defaults',
        preferences: mergeNotificationPreferences(
          user.notificationPreferences,
          hasVerifiedPhone
        ),
      });
    }

    const requestedWhatsapp = Boolean(body.preferences?.channels?.whatsapp);
    if (requestedWhatsapp && !hasVerifiedPhone) {
      return NextResponse.json(
        {
          error:
            'Please add and verify a legitimate WhatsApp phone number on your profile before enabling the WhatsApp Channel.',
          code: 'PHONE_REQUIRED_FOR_WHATSAPP',
        },
        { status: 403 }
      );
    }

    const merged = mergeNotificationPreferences(body.preferences, hasVerifiedPhone);
    user.notificationPreferences = merged;
    if (hasVerifiedPhone && merged.channels.whatsapp) {
      user.whatsappOptIn = true;
    }
    await user.save();

    try {
      const headerList = await headers();
      const ip = headerList.get('x-forwarded-for') || 'Unknown IP';
      await ActivityLog.create({
        userId: user._id,
        action: 'Updated alert & notification preferences',
        status: 'Success',
        type: 'success',
        ip,
      });
    } catch {}

    return NextResponse.json({
      success: true,
      message: 'Notification preferences saved',
      preferences: merged,
    });
  } catch (error) {
    console.error('Update notification preferences error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
