import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import ActivityLog from '@/models/ActivityLog';
import mongoose from 'mongoose';
import { validateWhatsAppPhone } from '@/lib/phone-validation';
import { headers } from 'next/headers';

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { phone } = await req.json();
    const validation = await validateWhatsAppPhone(phone);

    if (!validation.valid) {
      return NextResponse.json(
        {
          success: false,
          error: validation.reason || 'Invalid WhatsApp phone number',
        },
        { status: 400 }
      );
    }

    await connectToDatabase();
    const user = await User.findByIdAndUpdate(
      (session.user as any).id,
      {
        $set: {
          phone: validation.formattedPhone,
          phoneVerified: true,
        },
      },
      { new: true }
    ).select('-password');

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    try {
      const headerList = await headers();
      const ip = headerList.get('x-forwarded-for') || 'Unknown IP';
      await ActivityLog.create({
        userId: user._id,
        action: `Verified WhatsApp phone (${validation.formattedPhone})`,
        status: 'Success',
        type: 'success',
        ip,
      });
    } catch {}

    const db = mongoose.connection.db;
    const adminConfig = db
      ? await db.collection('adminconfig').findOne({ _id: 'configuration' as any })
      : null;

    return NextResponse.json({
      success: true,
      message: validation.countryHint
        ? `Legitimate ${validation.countryHint} WhatsApp number verified! WhatsApp Channel access unlocked.`
        : 'Legitimate WhatsApp number verified! WhatsApp Channel access unlocked.',
      phone: user.phone,
      phoneVerified: true,
      countryHint: validation.countryHint || null,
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
    console.error('WhatsApp phone verification error:', error);
    return NextResponse.json({ error: 'Failed to verify phone number' }, { status: 500 });
  }
}
