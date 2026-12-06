"use client";

export async function registerFinTrackServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }
  try {
    const registration = await navigator.serviceWorker.register("/sw.js");
    return registration;
  } catch (err) {
    console.warn("Service worker registration skipped:", err);
    return null;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a) return false;
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}

export async function requestAndSyncWebPushPermission(): Promise<{
  granted: boolean;
  permission: NotificationPermission | "unsupported";
  serverPushReady?: boolean;
}> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return { granted: false, permission: "unsupported" };
  }

  let permission = Notification.permission;
  if (permission === "default") {
    permission = await Notification.requestPermission();
  }

  const registration = await registerFinTrackServiceWorker();

  let pushSubJson: Record<string, unknown> | null = null;
  if (permission === "granted" && registration && "pushManager" in registration) {
    try {
      const vapid = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      let existing = await registration.pushManager.getSubscription();
      if (vapid) {
        const key = urlBase64ToUint8Array(vapid);
        // A subscription made with another server key cannot receive our pushes.
        if (existing && !sameKey(existing.options?.applicationServerKey, key)) {
          await existing.unsubscribe();
          existing = null;
        }
        if (!existing) {
          existing = await registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: key,
          });
        }
      }
      if (existing) pushSubJson = existing.toJSON() as Record<string, unknown>;
    } catch {
      // Native Notification API + Service Worker local notification fallback remains active
    }
  }

  let serverPushReady = false;
  try {
    const res = await fetch("/api/notifications/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        permission,
        subscription: pushSubJson || { browserGranted: permission === "granted" },
      }),
    });
    const data = await res.json().catch(() => ({}));
    serverPushReady = Boolean(data?.serverPushReady);
  } catch {}

  return {
    granted: permission === "granted",
    permission,
    serverPushReady,
  };
}

/** Turn Web Push off for this browser (unsubscribe + tell the server). */
export async function disableWebPushOnThisDevice(): Promise<void> {
  let endpoint: string | undefined;
  try {
    const registration = await registerFinTrackServiceWorker();
    const sub = await registration?.pushManager?.getSubscription();
    endpoint = sub?.endpoint;
    await sub?.unsubscribe();
  } catch {}
  try {
    await fetch("/api/notifications/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ permission: Notification.permission, disable: true, unsubscribeEndpoint: endpoint || "none" }),
    });
  } catch {}
}

export async function showBrowserAlertNotification(options: {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}): Promise<boolean> {
  if (typeof window === "undefined" || !("Notification" in window)) return false;
  if (Notification.permission !== "granted") return false;

  try {
    const registration = await registerFinTrackServiceWorker();
    if (registration) {
      await registration.showNotification(options.title, {
        body: options.body,
        icon: "/favicon.png",
        badge: "/favicon.png",
        tag: options.tag || "fintrack-alert",
        data: { url: options.url || "/dashboard/alerts" },
      });
      return true;
    }

    const notif = new Notification(options.title, {
      body: options.body,
      icon: "/favicon.png",
      tag: options.tag || "fintrack-alert",
    });
    notif.onclick = () => {
      window.focus();
      window.location.href = options.url || "/dashboard/alerts";
    };
    return true;
  } catch {
    return false;
  }
}
