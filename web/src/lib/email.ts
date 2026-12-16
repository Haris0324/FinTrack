import nodemailer from "nodemailer";

const emailUser = process.env.EMAIL_USER;
const emailPass = process.env.EMAIL_PASS;

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: emailUser,
    pass: emailPass,
  },
});

// Verify connection configuration
transporter.verify(function (error) {
  if (error) {
    console.error("SMTP Connection Error:", error);
  } else {
    console.log("SMTP Server is ready to take our messages");
  }
});

export const sendVerificationEmail = async (email: string, token: string) => {
  const baseUrl = process.env.NEXTAUTH_URL || `https://${process.env.VERCEL_URL}`;
  const verifyUrl = `${baseUrl}/verify-email?token=${token}`;

  await transporter.sendMail({
    from: `"FinTrack" <${emailUser}>`,
    to: email,
    subject: "Verify your FinTrack account",
    // plain-text copy: HTML-only mail is more likely to be filtered into Spam
    text: `Welcome to FinTrack!\n\nOpen this link to verify your email address and activate your account:\n${verifyUrl}\n\nThe link expires in 24 hours. If you did not sign up, you can ignore this email.`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
        <h2 style="color: #F97316;">Welcome to FinTrack!</h2>
        <p>You're almost there. Please click the button below to verify your email address and activate your account.</p>
        <a href="${verifyUrl}" style="display: inline-block; background-color: #F97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; margin-top: 20px; font-weight: bold;">Verify Email</a>
        <p style="margin-top: 30px; font-size: 12px; color: #666;">If you did not request this email, you can safely ignore it.</p>
      </div>
    `,
  });
};

export const sendPasswordResetEmail = async (email: string, token: string) => {
  const baseUrl = process.env.NEXTAUTH_URL || `https://${process.env.VERCEL_URL}`;
  const resetUrl = `${baseUrl}/reset-password?token=${token}`;

  await transporter.sendMail({
    from: `"FinTrack" <${emailUser}>`,
    to: email,
    subject: "Reset your FinTrack password",
    text: `We received a request to reset your FinTrack password.\n\nOpen this link to choose a new password:\n${resetUrl}\n\nIf you did not request this, you can ignore this email.`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
        <h2 style="color: #F97316;">Reset Password</h2>
        <p>We received a request to reset your password. Click the button below to choose a new password.</p>
        <a href="${resetUrl}" style="display: inline-block; background-color: #F97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; margin-top: 20px; font-weight: bold;">Reset Password</a>
        <p style="margin-top: 30px; font-size: 12px; color: #666;">If you did not request this email, you can safely ignore it.</p>
      </div>
    `,
  });
};

export const sendAdminInviteEmail = async (email: string, token: string) => {
  const configuredBaseUrl = process.env.NEXTAUTH_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "");
  if (!configuredBaseUrl) throw new Error("Application URL is not configured");

  const inviteUrl = new URL("/accept-invite", configuredBaseUrl);
  inviteUrl.searchParams.set("token", token);

  await transporter.sendMail({
    from: `"FinTrack" <${emailUser}>`,
    to: email,
    subject: "You have been invited to FinTrack",
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
        <h2 style="color: #F97316;">Set up your FinTrack account</h2>
        <p>An administrator invited you to create a FinTrack account. Use the link below to choose your password. This link expires in 24 hours and can only be used once.</p>
        <a href="${inviteUrl.toString()}" style="display: inline-block; background-color: #F97316; color: white; padding: 12px 24px; text-decoration: none; border-radius: 5px; margin-top: 20px; font-weight: bold;">Accept invitation</a>
        <p style="margin-top: 30px; font-size: 12px; color: #666;">If you were not expecting this invitation, you can ignore this email.</p>
      </div>
    `,
  });
};
export const send2FACodeEmail = async (email: string, code: string) => {
  await transporter.sendMail({
    from: `"FinTrack" <${emailUser}>`,
    to: email,
    subject: "FinTrack - Your 2-Factor Authentication Code",
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
        <h2 style="color: #F97316;">Authentication Code</h2>
        <p>Please use the following 6-digit code to complete your sign-in process:</p>
        <div style="background-color: #f4f4f5; padding: 20px; text-align: center; border-radius: 8px; margin: 20px 0;">
          <h1 style="margin: 0; color: #1e293b; letter-spacing: 5px; font-size: 32px;">${code}</h1>
        </div>
        <p>This code will expire in 10 minutes.</p>
        <p style="margin-top: 30px; font-size: 12px; color: #666;">If you did not request this code, please secure your account immediately.</p>
      </div>
    `,
  });
};

export interface AlertEmailPayload {
  title: string;
  source?: string;
  link?: string;
  sentiment?: string;
  confidence?: number;
  predictedDirection?: string;
  estimatedPriceChangePct?: string;
  impactLevel?: string;
}

export interface AlertContentOptions {
  includeHeadline?: boolean;
  includeSentiment?: boolean;
  includePredictedImpact?: boolean;
  includeConfidence?: boolean;
}

export const sendNewsAlertEmail = async (
  email: string,
  alerts: AlertEmailPayload[],
  options: AlertContentOptions = {},
  subjectOverride?: string
) => {
  if (!emailUser || !emailPass) {
    throw new Error("SMTP email credentials are not configured");
  }

  const includeHeadline = options.includeHeadline !== false;
  const includeSentiment = options.includeSentiment !== false;
  const includePredictedImpact = options.includePredictedImpact !== false;
  const includeConfidence = options.includeConfidence !== false;

  const baseUrl = process.env.NEXTAUTH_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000");

  const rowsHtml = alerts.slice(0, 10).map((alert) => {
    const isBull = (alert.predictedDirection || "").toUpperCase() === "BULLISH";
    const isBear = (alert.predictedDirection || "").toUpperCase() === "BEARISH";
    const dirColor = isBull ? "#10B981" : isBear ? "#EF4444" : "#64748B";
    return `
      <div style="padding: 14px; border: 1px solid #e2e8f0; border-radius: 8px; margin-bottom: 12px; background: #f8fafc;">
        <div style="font-size: 11px; font-weight: bold; color: #F97316; margin-bottom: 4px;">
          ${alert.impactLevel || "HIGH IMPACT"} • ${alert.source || "FinTrack News"}
        </div>
        ${includeHeadline ? `<div style="font-size: 15px; font-weight: bold; color: #0f172a; margin-bottom: 8px;">${alert.title}</div>` : ""}
        <div style="font-size: 12px; color: #334155;">
          ${includeSentiment ? `<span style="margin-right: 12px;">Sentiment: <strong>${alert.sentiment || "NEUTRAL"}</strong></span>` : ""}
          ${includePredictedImpact ? `<span style="margin-right: 12px; color: ${dirColor};">Predicted Impact: <strong>${alert.predictedDirection || "NEUTRAL"} (${alert.estimatedPriceChangePct || "0.00%"})</strong></span>` : ""}
          ${includeConfidence && alert.confidence ? `<span>Confidence: <strong>${alert.confidence}%</strong></span>` : ""}
        </div>
        ${alert.link ? `<div style="margin-top: 8px;"><a href="${alert.link}" style="font-size: 12px; color: #2563eb; text-decoration: none;">Read full article →</a></div>` : ""}
      </div>
    `;
  }).join("");

  await transporter.sendMail({
    from: `"FinTrack Alerts" <${emailUser}>`,
    to: email,
    subject: subjectOverride || `FinTrack Alert: ${alerts.length} Market Impact Signal${alerts.length > 1 ? "s" : ""}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
        <h2 style="color: #F97316; margin-top: 0;">FinTrack Market Intelligence Alert</h2>
        <p style="color: #475569; font-size: 13px;">Prioritized Bitcoin & Global Financial News Signals matching your alert preferences:</p>
        ${rowsHtml}
        <div style="margin-top: 20px; text-align: center;">
          <a href="${baseUrl}/dashboard/alerts" style="display: inline-block; background-color: #F97316; color: white; padding: 10px 20px; text-decoration: none; border-radius: 6px; font-weight: bold; font-size: 13px;">Open Alerts Console</a>
        </div>
      </div>
    `,
  });
};

/** Plain announcement e-mail from an administrator (Admin Panel → Announcements). */
export const sendAnnouncementEmail = async (email: string, title: string, body: string) => {
  const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
  await transporter.sendMail({
    from: `"FinTrack" <${emailUser}>`,
    to: email,
    subject: `FinTrack announcement: ${title}`,
    text: `${title}\n\n${body}\n\n— FinTrack`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px"><h2 style="color:#f97316">${escape(title)}</h2><p style="white-space:pre-line;color:#333">${escape(body)}</p><p style="color:#888;font-size:12px">You receive this because System Updates are enabled in your FinTrack notification settings.</p></div>`,
  });
};

/** Personal alert to the signed-in user (price target hit, watchlist keyword match). */
export const sendPersonalAlertEmail = async (email: string, subject: string, lines: string[], link?: string) => {
  const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
  const appUrl = process.env.APP_URL || process.env.NEXTAUTH_URL || '';
  await transporter.sendMail({
    from: `"FinTrack Alerts" <${emailUser}>`,
    to: email,
    subject,
    text: `${lines.join('\n')}${link ? `\n\n${link}` : ''}\n\nManage alerts: ${appUrl}/dashboard/settings\n— FinTrack`,
    html: `<div style="font-family:Arial,sans-serif;max-width:560px"><h2 style="color:#f97316">${escape(subject)}</h2>${lines
      .map((l) => `<p style="color:#333">${escape(l)}</p>`)
      .join('')}${link ? `<p><a href="${escape(link)}" style="color:#f97316">Open</a></p>` : ''}<p style="color:#888;font-size:12px">Sent because e-mail alerts are on in your FinTrack settings. <a href="${escape(appUrl)}/dashboard/settings">Manage alerts</a></p></div>`,
  });
};

/** Only send to verified addresses with the e-mail channel switched on. */
export function canEmailUser(user: any, channel: 'email' | 'priceAlerts' = 'email'): boolean {
  const ch = user?.notificationPreferences?.channels || {};
  if (!user?.email || user?.isVerified === false || ch.email === false) return false;
  return channel === 'priceAlerts' ? ch.priceAlerts !== false : true;
}
