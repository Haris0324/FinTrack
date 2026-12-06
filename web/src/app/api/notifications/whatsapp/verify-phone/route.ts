import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import ActivityLog from '@/models/ActivityLog';
import mongoose from 'mongoose';
import crypto from 'crypto';
import { validateWhatsAppPhone } from '@/lib/phone-validation';
import { headers } from 'next/headers';
import {
  checkNumberOnWhatsApp,
  getWhatsAppChannelInfo,
  sendWhatsAppText,
  toWhapiRecipient,
  whatsappProviderConfigured,
} from '@/lib/whatsapp-provider';

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_SENDS_PER_WINDOW = 3;
const SEND_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;

function hashCode(userId: string, phone: string, code: string): string {
  const secret = process.env.NEXTAUTH_SECRET || 'fintrack-otp';
  return crypto.createHmac('sha256', secret).update(`${userId}|${phone}|${code}`).digest('hex');
}

async function logActivity(userId: unknown, action: string, ok = true) {
  try {
    const headerList = await headers();
    await ActivityLog.create({
      userId,
      action,
      status: ok ? 'Success' : 'Failed',
      type: ok ? 'success' : 'warning',
      ip: headerList.get('x-forwarded-for') || 'Unknown IP',
    });
  } catch {}
}

async function channelInfo() {
  const db = mongoose.connection.db;
  const adminConfig = db ? await db.collection('adminconfig').findOne({ _id: 'configuration' as any }) : null;
  return getWhatsAppChannelInfo(adminConfig);
}

/**
 * Two-step WhatsApp number verification.
 *   step 1: { phone }          -> format check, WhatsApp existence check, 6-digit code sent over WhatsApp
 *   step 2: { phone, code }    -> code checked, phone marked verified (method 'whatsapp_otp')
 * Without a WhatsApp provider (WHAPI_TOKEN unset) it falls back to the previous
 * format-only verification so the feature keeps working in development.
 */
export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const userId = String((session.user as any).id);
    const body = await req.json().catch(() => ({}));
    const validation = await validateWhatsAppPhone(body?.phone);
    if (!validation.valid) {
      return NextResponse.json(
        { success: false, error: validation.reason || 'Invalid WhatsApp phone number' },
        { status: 400 }
      );
    }
    const phone = validation.formattedPhone;

    await connectToDatabase();
    const user = await User.findById(userId);
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // ---------- development fallback: no provider configured ----------
    if (!whatsappProviderConfigured()) {
      user.phone = phone;
      user.phoneVerified = true;
      user.phoneVerificationMethod = 'format_only';
      await user.save();
      await logActivity(user._id, `Verified WhatsApp phone format (${phone})`);
      return NextResponse.json({
        success: true,
        step: 'verified',
        method: 'format_only',
        message:
          'Phone number format verified. (Live WhatsApp code verification activates once the administrator configures WHAPI_TOKEN.)',
        phone,
        phoneVerified: true,
        countryHint: validation.countryHint || null,
        whatsappChannel: await channelInfo(),
      });
    }

    const code = typeof body?.code === 'string' ? body.code.replace(/\D/g, '') : '';

    // ---------- step 2: confirm the code ----------
    if (code) {
      const otp = user.phoneOtp || {};
      if (!otp.codeHash || otp.pendingPhone !== phone) {
        return NextResponse.json({ error: 'Request a new verification code for this number first.' }, { status: 400 });
      }
      if (!otp.expiresAt || new Date(otp.expiresAt).getTime() < Date.now()) {
        return NextResponse.json({ error: 'The verification code has expired. Request a new one.' }, { status: 400 });
      }
      if ((otp.attempts || 0) >= MAX_ATTEMPTS) {
        return NextResponse.json({ error: 'Too many wrong codes. Request a new one.' }, { status: 429 });
      }
      const expected = Buffer.from(otp.codeHash, 'hex');
      const given = Buffer.from(hashCode(userId, phone, code), 'hex');
      if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
        user.phoneOtp.attempts = (otp.attempts || 0) + 1;
        await user.save();
        await logActivity(user._id, `Wrong WhatsApp verification code (${phone})`, false);
        return NextResponse.json(
          { error: `Incorrect code. ${MAX_ATTEMPTS - user.phoneOtp.attempts} attempt(s) left.` },
          { status: 400 }
        );
      }
      user.phone = phone;
      user.phoneVerified = true;
      user.phoneVerificationMethod = 'whatsapp_otp';
      user.phoneOtp = { pendingPhone: '', codeHash: '', expiresAt: undefined, attempts: 0, sentAt: otp.sentAt || [] };
      await user.save();
      await logActivity(user._id, `Verified WhatsApp phone via WhatsApp code (${phone})`);
      return NextResponse.json({
        success: true,
        step: 'verified',
        method: 'whatsapp_otp',
        message: 'WhatsApp number verified! WhatsApp Channel access unlocked.',
        phone,
        phoneVerified: true,
        countryHint: validation.countryHint || null,
        whatsappChannel: await channelInfo(),
      });
    }

    // ---------- step 1: existence check + send code ----------
    const recent = ((user.phoneOtp?.sentAt || []) as Date[])
      .map((d) => new Date(d).getTime())
      .filter((t) => Date.now() - t < SEND_WINDOW_MS);
    if (recent.length >= MAX_SENDS_PER_WINDOW) {
      return NextResponse.json(
        { error: 'Too many codes requested. Please wait 15 minutes and try again.' },
        { status: 429 }
      );
    }

    const existence = await checkNumberOnWhatsApp(phone);
    if (existence === 'not_on_whatsapp') {
      await logActivity(user._id, `Phone has no WhatsApp account (${phone})`, false);
      return NextResponse.json(
        { error: 'No WhatsApp account exists for this number. Enter the number you use on WhatsApp.' },
        { status: 400 }
      );
    }

    const newCode = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    const sent = await sendWhatsAppText(
      toWhapiRecipient(phone),
      `FinTrack verification code: ${newCode}\n\nIt expires in 10 minutes. If you did not request this, ignore this message.`
    );
    if (!sent.sent) {
      return NextResponse.json(
        { error: `Could not send a WhatsApp code to this number (${sent.error || 'provider error'}).` },
        { status: 502 }
      );
    }

    user.phoneOtp = {
      pendingPhone: phone,
      codeHash: hashCode(userId, phone, newCode),
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
      attempts: 0,
      sentAt: [...recent.map((t) => new Date(t)), new Date()],
    };
    await user.save();
    await logActivity(user._id, `Sent WhatsApp verification code (${phone})`);

    return NextResponse.json({
      success: true,
      step: 'code_sent',
      message: `A 6-digit code was sent to ${phone} on WhatsApp.`,
      phone,
      phoneVerified: Boolean(user.phoneVerified && user.phone === phone),
    });
  } catch (error) {
    console.error('WhatsApp phone verification error:', error);
    return NextResponse.json({ error: 'Failed to verify phone number' }, { status: 500 });
  }
}
