/**
 * Server-side Web Push sender (VAPID). Requires:
 *   NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (mailto: or https: URL)
 * The data pipeline (Render) sends the same way with pywebpush and the same keys.
 */
import webpush from 'web-push';

export type StoredPushSubscription = {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
};

let configured: boolean | null = null;

export function webPushConfigured(): boolean {
  if (configured !== null) return configured;
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return (configured = false);
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@fintrack.app', pub, priv);
    configured = true;
  } catch (err) {
    console.error('Invalid VAPID configuration:', err);
    configured = false;
  }
  return configured;
}

export function isRealPushSubscription(sub: unknown): sub is StoredPushSubscription {
  const s = sub as StoredPushSubscription;
  return Boolean(
    s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.keys?.p256dh && s.keys?.auth
  );
}

export type PushPayload = { title: string; body: string; url?: string; tag?: string };

/**
 * Sends to every subscription. Returns delivered count and the endpoints that
 * are permanently gone (404/410) so the caller can remove them.
 */
export async function sendWebPush(
  subscriptions: StoredPushSubscription[],
  payload: PushPayload
): Promise<{ delivered: number; expired: string[]; errors: string[] }> {
  const result = { delivered: 0, expired: [] as string[], errors: [] as string[] };
  if (!webPushConfigured()) {
    result.errors.push('Web Push is not configured on the server (VAPID keys missing).');
    return result;
  }
  const body = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url || '/dashboard/alerts',
    tag: payload.tag || 'fintrack-alert',
  });
  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, body, { TTL: 3600, urgency: 'high' });
        result.delivered += 1;
      } catch (err: any) {
        if (err?.statusCode === 404 || err?.statusCode === 410) result.expired.push(sub.endpoint);
        else result.errors.push(err?.body || err?.message || 'push failed');
      }
    })
  );
  return result;
}

/** Subscriptions stored on a user document (new array + legacy single field). */
export function userPushSubscriptions(user: any): StoredPushSubscription[] {
  const list: unknown[] = [...(Array.isArray(user?.pushSubscriptions) ? user.pushSubscriptions : [])];
  if (user?.pushSubscription) list.push(user.pushSubscription);
  const seen = new Set<string>();
  return list.filter((s): s is StoredPushSubscription => {
    if (!isRealPushSubscription(s) || seen.has(s.endpoint)) return false;
    seen.add(s.endpoint);
    return true;
  });
}
