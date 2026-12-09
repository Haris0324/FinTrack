import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth-options";
import connectToDatabase from "@/lib/mongoose";
import mongoose from "mongoose";
import { isCurrentAdmin } from "@/lib/admin-auth";

export async function PUT(request: Request) {
  const session = await getServerSession(authOptions);
  if (!(await isCurrentAdmin(session))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  try {
    const body: unknown = await request.json();
    const {
      highImpactThresholdPct,
      mediumImpactThresholdPct,
      emailAlertsEnabled,
      alertEmail,
      whatsappChannelEnabled,
      whatsappChannelName,
      whatsappChannelUrl,
      whatsappWebhookUrl,
      whatsappAutoBroadcast,
      whatsappBroadcastLevel,
      batchDigestIntervalMins,
      priceAlertThresholdPct,
    } = body as Record<string, unknown>;

    if (
      typeof highImpactThresholdPct !== "number" ||
      !Number.isFinite(highImpactThresholdPct) ||
      highImpactThresholdPct < 0.25 ||
      highImpactThresholdPct > 15
    ) {
      return NextResponse.json(
        { error: "High impact threshold must be between 0.25% and 15%" },
        { status: 400 }
      );
    }

    const mediumPct =
      typeof mediumImpactThresholdPct === "number" &&
      Number.isFinite(mediumImpactThresholdPct) &&
      mediumImpactThresholdPct >= 0.1 &&
      mediumImpactThresholdPct < highImpactThresholdPct
        ? mediumImpactThresholdPct
        : 0.5;

    if (
      typeof emailAlertsEnabled !== "boolean" ||
      typeof alertEmail !== "string" ||
      (emailAlertsEnabled && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(alertEmail))
    ) {
      return NextResponse.json(
        { error: "Enter a valid alert email and notification setting" },
        { status: 400 }
      );
    }

    const waEnabled = typeof whatsappChannelEnabled === "boolean" ? whatsappChannelEnabled : true;
    const waAuto = typeof whatsappAutoBroadcast === "boolean" ? whatsappAutoBroadcast : true;
    // which predictions the pipeline posts to the WhatsApp channel: every prediction (default), medium+ or high only
    const waLevel = whatsappBroadcastLevel === "medium" || whatsappBroadcastLevel === "high" ? whatsappBroadcastLevel : "all";
    const waName =
      typeof whatsappChannelName === "string" && whatsappChannelName.trim()
        ? whatsappChannelName.trim()
        : "FinTrack Official BTC Signals";
    const waUrl =
      typeof whatsappChannelUrl === "string" && whatsappChannelUrl.trim()
        ? whatsappChannelUrl.trim()
        : "";
    const waWebhook =
      typeof whatsappWebhookUrl === "string" ? whatsappWebhookUrl.trim() : "";

    if (waEnabled && waUrl && !/^https:\/\/(whatsapp\.com|chat\.whatsapp\.com|wa\.me)\//i.test(waUrl)) {
      return NextResponse.json(
        { error: "WhatsApp Channel / Community URL must start with https://whatsapp.com/, https://chat.whatsapp.com/, or https://wa.me/" },
        { status: 400 }
      );
    }
    if (waWebhook && !/^https?:\/\//i.test(waWebhook)) {
      return NextResponse.json(
        { error: "WhatsApp webhook URL must start with http:// or https://" },
        { status: 400 }
      );
    }

    const batchMins =
      typeof batchDigestIntervalMins === "number" &&
      Number.isFinite(batchDigestIntervalMins) &&
      batchDigestIntervalMins >= 5 &&
      batchDigestIntervalMins <= 1440
        ? Math.round(batchDigestIntervalMins)
        : 60;

    const priceAlertPct =
      typeof priceAlertThresholdPct === "number" &&
      Number.isFinite(priceAlertThresholdPct) &&
      priceAlertThresholdPct >= 0.5 &&
      priceAlertThresholdPct <= 20
        ? priceAlertThresholdPct
        : 3;

    await connectToDatabase();
    const db = mongoose.connection.db;
    if (!db) throw new Error("Database unavailable");

    await db.collection<{ _id: string } & Record<string, unknown>>("adminconfig").updateOne(
      { _id: "configuration" },
      {
        $set: {
          highImpactThresholdPct,
          mediumImpactThresholdPct: mediumPct,
          emailAlertsEnabled,
          alertEmail: alertEmail.trim().toLowerCase(),
          whatsappChannelEnabled: waEnabled,
          whatsappChannelName: waName,
          whatsappChannelUrl: waUrl,
          whatsappWebhookUrl: waWebhook,
          whatsappAutoBroadcast: waAuto,
          whatsappBroadcastLevel: waLevel,
          batchDigestIntervalMins: batchMins,
          priceAlertThresholdPct: priceAlertPct,
          updatedAt: new Date(),
          updatedBy: session?.user?.email ?? "",
        },
      },
      { upsert: true }
    );

    return NextResponse.json({
      success: true,
      highImpactThresholdPct,
      mediumImpactThresholdPct: mediumPct,
      whatsappChannelEnabled: waEnabled,
      whatsappChannelName: waName,
      whatsappChannelUrl: waUrl,
    });
  } catch (error) {
    console.error("Admin model setting update error:", error);
    return NextResponse.json({ error: "Could not update admin notification settings" }, { status: 500 });
  }
}
