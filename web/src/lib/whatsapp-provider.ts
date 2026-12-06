/**
 * WhatsApp delivery provider (server-only).
 *
 * WhatsApp's official Cloud API cannot post into WhatsApp *Channels*, so
 * FinTrack uses Whapi.Cloud (https://whapi.cloud), which can:
 *   - check whether a phone number has a WhatsApp account   POST /contacts
 *   - send a text (used for the one-time verification code) POST /messages/text
 *   - post into a Channel you own ("<id>@newsletter")       POST /messages/text
 *
 * Environment (server only — never NEXT_PUBLIC_):
 *   WHAPI_TOKEN           API token from the Whapi channel page
 *   WHAPI_BASE_URL        optional, default https://gate.whapi.cloud
 *   WHATSAPP_CHANNEL_ID   e.g. 120363171744447809@newsletter (GET /newsletters)
 *
 * When WHAPI_TOKEN is not set, every function reports `configured: false` and
 * callers fall back to format-only validation / webhook delivery.
 */

const DEFAULT_BASE = 'https://gate.whapi.cloud';

export function whatsappProviderConfigured(): boolean {
  return Boolean(process.env.WHAPI_TOKEN);
}

export function whatsappChannelConfigured(): boolean {
  return whatsappProviderConfigured() && /^\d{10,18}@newsletter$/.test(process.env.WHATSAPP_CHANNEL_ID || '');
}

function base(): string {
  return (process.env.WHAPI_BASE_URL || DEFAULT_BASE).replace(/\/+$/, '');
}

async function call(path: string, init: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
  const res = await fetch(`${base()}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.WHAPI_TOKEN}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(15000),
    cache: 'no-store',
  });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

/** E.164 (+923001234567) -> Whapi recipient (923001234567). */
export function toWhapiRecipient(e164: string): string {
  return e164.replace(/[^\d]/g, '');
}

export type WhatsAppExistence = 'exists' | 'not_on_whatsapp' | 'unknown';

export async function checkNumberOnWhatsApp(e164: string): Promise<WhatsAppExistence> {
  if (!whatsappProviderConfigured()) return 'unknown';
  try {
    const r = await call('/contacts', {
      method: 'POST',
      body: JSON.stringify({ blocking: 'wait', contacts: [toWhapiRecipient(e164)], force_check: false }),
    });
    if (!r.ok) return 'unknown';
    const status = r.data?.contacts?.[0]?.status;
    if (status === 'valid') return 'exists';
    if (status === 'invalid') return 'not_on_whatsapp';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function sendWhatsAppText(to: string, body: string): Promise<{ sent: boolean; error?: string }> {
  if (!whatsappProviderConfigured()) return { sent: false, error: 'WhatsApp provider not configured' };
  try {
    const r = await call('/messages/text', { method: 'POST', body: JSON.stringify({ to, body }) });
    if (r.ok && r.data?.sent !== false) return { sent: true };
    return { sent: false, error: r.data?.error?.message || r.data?.message || `HTTP ${r.status}` };
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : 'request failed' };
  }
}

/** Post a message into the FinTrack WhatsApp Channel (admin-only broadcast). */
export async function postToWhatsAppChannel(body: string): Promise<{ sent: boolean; error?: string }> {
  if (!whatsappChannelConfigured()) return { sent: false, error: 'WhatsApp channel not configured' };
  return sendWhatsAppText(process.env.WHATSAPP_CHANNEL_ID as string, body);
}

/** Public invite URL of the channel: admin setting > env > none (never a made-up link). */
export function resolveChannelUrl(adminUrl?: string | null): string | null {
  const url = (adminUrl || process.env.NEXT_PUBLIC_WHATSAPP_CHANNEL_URL || '').trim();
  if (!url || /0029VbFinTrackSignals/.test(url)) return null; // old placeholder value
  return url;
}

export type WhatsAppChannelInfo = {
  enabled: boolean;
  name: string;
  /** Public invite URL, or null when the admin has not configured one yet. */
  url: string | null;
  /** True when the pipeline can auto-post predictions into the channel. */
  autoPostReady: boolean;
  /** True when numbers are verified with a WhatsApp one-time code. */
  otpVerification: boolean;
};

export function getWhatsAppChannelInfo(adminConfig?: Record<string, any> | null): WhatsAppChannelInfo {
  return {
    enabled: adminConfig?.whatsappChannelEnabled ?? true,
    name: adminConfig?.whatsappChannelName || 'FinTrack Official BTC Signals',
    url: resolveChannelUrl(adminConfig?.whatsappChannelUrl),
    autoPostReady: whatsappChannelConfigured() || /^https?:\/\//i.test(String(adminConfig?.whatsappWebhookUrl || '')),
    otpVerification: whatsappProviderConfigured(),
  };
}
