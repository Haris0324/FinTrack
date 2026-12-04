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

export async function requestAndSyncWebPushPermission(): Promise<{
  granted: boolean;
  permission: NotificationPermission | "unsupported";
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
      const existing = await registration.pushManager.getSubscription();
      if (existing) {
        pushSubJson = existing.toJSON() as Record<string, unknown>;
      } else if (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) {
        const sub = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
        });
        pushSubJson = sub.toJSON() as Record<string, unknown>;
      }
    } catch {
      // Native Notification API + Service Worker local notification fallback remains active
    }
  }

  try {
    await fetch("/api/notifications/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        permission,
        subscription: pushSubJson || { browserGranted: permission === "granted" },
      }),
    });
  } catch {}

  return {
    granted: permission === "granted",
    permission,
  };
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
