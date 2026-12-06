import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import User from '@/models/User';
import ActivityLog from '@/models/ActivityLog';
import { uploadToCloudinary } from '@/lib/cloudinary';
import { validateWhatsAppPhone } from '@/lib/phone-validation';
import { headers } from 'next/headers';
import { whatsappProviderConfigured } from '@/lib/whatsapp-provider';

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { name, phone, company, position, profilePicture } = body;

    await connectToDatabase();

    const updateData: any = {};
    if (name !== undefined) updateData.name = name;
    if (phone !== undefined) {
      const trimmedPhone = String(phone).trim();
      if (trimmedPhone === "") {
        updateData.phone = "";
        updateData.phoneVerified = false;
        updateData.whatsappOptIn = false;
        updateData["notificationPreferences.channels.whatsapp"] = false;
      } else {
        const validation = await validateWhatsAppPhone(trimmedPhone);
        if (!validation.valid) {
          return NextResponse.json(
            { error: validation.reason || 'Enter a legitimate WhatsApp phone number (e.g. +923001234567)' },
            { status: 400 }
          );
        }
        updateData.phone = validation.formattedPhone;
        if (whatsappProviderConfigured()) {
          // Live mode: a number only counts as verified after the WhatsApp code
          // step. Keep verification if the number did not change.
          const current = await User.findById((session.user as any).id).select('phone phoneVerified phoneVerificationMethod');
          const unchanged = current?.phone === validation.formattedPhone && current?.phoneVerified;
          updateData.phoneVerified = Boolean(unchanged);
          updateData.phoneVerificationMethod = unchanged ? current?.phoneVerificationMethod || 'format_only' : '';
          if (!unchanged) {
            updateData.whatsappOptIn = false;
            updateData["notificationPreferences.channels.whatsapp"] = false;
          }
        } else {
          updateData.phoneVerified = true;
          updateData.phoneVerificationMethod = 'format_only';
        }
      }
    }
    if (company !== undefined) updateData.company = company;
    if (position !== undefined) updateData.position = position;
    
    if (profilePicture) {
      updateData.profilePicture = await uploadToCloudinary(profilePicture);
    } else if (profilePicture === "") {
      updateData.profilePicture = ""; // Handle removal
    }

    const user = await User.findByIdAndUpdate(
      (session.user as any).id,
      { $set: updateData },
      { returnDocument: "after" }
    );

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Log Activity
    try {
      const headerList = await headers();
      const ip = headerList.get('x-forwarded-for') || 'Unknown IP';
      await ActivityLog.create({
        userId: user._id,
        action: 'Updated profile information',
        status: 'Success',
        type: 'success',
        ip
      });
    } catch(err) {
      console.error("Failed to log activity:", err);
    }

    return NextResponse.json({ 
      success: true, 
      user: {
        name: user.name,
        phone: user.phone,
        phoneVerified: Boolean(user.phoneVerified),
        whatsappOptIn: Boolean(user.whatsappOptIn),
        company: user.company,
        position: user.position,
        profilePicture: user.profilePicture
      }
    });

  } catch (error: any) {
    console.error("Profile update error:", error);
    return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
  }
}
