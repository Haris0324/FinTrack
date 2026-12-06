"use client";

import {
  Bell,
  User as UserIcon,
  Sun,
  Moon,
  AlertTriangle,
  CheckCheck,
  ExternalLink,
  BellRing,
  ArrowLeftRight,
} from "lucide-react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useState, useEffect, useRef, useCallback } from "react";
import { useTheme } from "@/components/providers/ThemeProvider";
import { useRouter } from "next/navigation";
import {
  requestAndSyncWebPushPermission,
  showBrowserAlertNotification,
} from "@/lib/web-push-client";
import toast from "react-hot-toast";

export default function HeaderActions() {
  const { data: session } = useSession();
  const { theme, toggleTheme } = useTheme();
  const router = useRouter();
  const [showNotifications, setShowNotifications] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [webPushEnabled, setWebPushEnabled] = useState(true);
  const [pushPerm, setPushPerm] = useState<string>("default");
  const seenAlertIdsRef = useRef<Set<string>>(new Set());
  const isFirstFetchRef = useRef(true);

  const fetchAlerts = useCallback(async () => {
    try {
      const res = await fetch("/api/alerts?limit=8", { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success) {
        const list = data.alerts || [];
        setNotifications(list);
        setUnreadCount(data.stats?.unreadCount ?? list.filter((a: any) => !a.isRead).length);
        const allowPush = data.preferences?.channels?.webPush !== false;
        setWebPushEnabled(allowPush);

        // Trigger real browser push for newly arrived High Impact alerts on subsequent polls
        if (!isFirstFetchRef.current && allowPush) {
          for (const item of list) {
            if (
              !seenAlertIdsRef.current.has(item._id) &&
              !item.isRead &&
              item.impactLevel === "HIGH IMPACT" &&
              item.deliveryMode === "immediate" &&
              // the server already delivered a real Web Push for this alert
              !(Array.isArray(item.channelsDispatched) && item.channelsDispatched.includes("web_push"))
            ) {
              void showBrowserAlertNotification({
                title: `FinTrack: ${item.impactLevel}`,
                body: `${item.title} (${item.predictedDirection} ${item.estimatedPriceChangePct})`,
                url: "/dashboard/alerts",
                // same tag as the server push, so the OS shows it only once
                tag: item.articleId ? `alert-${item.articleId}` : item._id,
              });
            }
          }
        }
        list.forEach((item: any) => seenAlertIdsRef.current.add(item._id));
        isFirstFetchRef.current = false;
      }
    } catch (err) {
      console.error("Failed to load alerts", err);
    }
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setPushPerm(Notification.permission);
    }
    void fetchAlerts();
    const interval = setInterval(() => {
      void fetchAlerts();
    }, 45000);
    return () => clearInterval(interval);
  }, [fetchAlerts]);

  const scrollToNews = () => {
    const newsElement = document.getElementById("live-news");
    if (newsElement) {
      newsElement.scrollIntoView({ behavior: "smooth" });
    } else {
      router.push("/dashboard#live-news");
    }
  };

  const handleOpenNotifications = () => {
    setShowNotifications(!showNotifications);
  };

  const handleMarkAllRead = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    setUnreadCount(0);
    try {
      await fetch("/api/alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "markAllRead" }),
      });
    } catch {}
  };

  const handleAlertClick = async (alert: any) => {
    setShowNotifications(false);
    if (!alert.isRead) {
      setNotifications((prev) =>
        prev.map((n) => (n._id === alert._id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      try {
        await fetch("/api/alerts", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "markRead", alertId: alert._id }),
        });
      } catch {}
    }
    router.push("/dashboard/alerts");
  };

  const handleEnableBrowserPush = async (e: React.MouseEvent) => {
    e.stopPropagation();
    const result = await requestAndSyncWebPushPermission();
    setPushPerm(result.permission);
    if (result.granted) {
      setWebPushEnabled(true);
      toast.success("Browser Push notifications enabled!");
    } else {
      toast.error("Please allow notifications in browser site settings");
    }
  };

  return (
    <div className="flex shrink-0 items-center gap-1.5 md:gap-2 xl:gap-3">
      <Link
        href="/dashboard/trade"
        title="Trade Bitcoin"
        aria-label="Trade Bitcoin"
        className="inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-primary/30 bg-primary/10 px-2.5 text-xs font-semibold text-primary transition-colors hover:bg-primary hover:text-white lg:px-3"
      >
        <ArrowLeftRight className="h-4 w-4" />
        <span className="hidden lg:inline">Trade BTC</span>
      </Link>

      <button
        onClick={scrollToNews}
        className="hidden lg:flex shrink-0 items-center gap-2 whitespace-nowrap px-3 py-1.5 rounded-full bg-card border border-card-border text-xs font-medium hover:bg-card-border transition-colors text-foreground cursor-pointer"
      >
        <span className="w-2 h-2 rounded-full bg-primary animate-pulse"></span>
        Live Updates
      </button>

      {/* Theme Toggle Button */}
      <button
        onClick={toggleTheme}
        aria-label="Toggle theme"
        title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
        className="p-2 rounded-full hover:bg-card border border-transparent hover:border-card-border transition-colors relative focus:outline-none cursor-pointer"
      >
        {theme === "dark" ? (
          <Sun className="w-5 h-5 text-amber-400 hover:rotate-45 transition-transform duration-300" />
        ) : (
          <Moon className="w-5 h-5 text-indigo-600 hover:-rotate-12 transition-transform duration-300" />
        )}
      </button>

      <div className="relative">
        <button
          onClick={handleOpenNotifications}
          aria-label="Notifications"
          className="p-2 rounded-full hover:bg-card border border-transparent hover:border-card-border transition-colors relative focus:outline-none cursor-pointer"
        >
          <Bell className="w-5 h-5 text-muted hover:text-foreground transition-colors" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[17px] h-[17px] px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center shadow">
              {unreadCount > 9 ? "9+" : unreadCount}
            </span>
          )}
        </button>

        {showNotifications && (
          <>
            <div
              className="fixed inset-0 z-40"
              onClick={() => setShowNotifications(false)}
            />
            <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-card border border-card-border rounded-xl shadow-2xl z-50 overflow-hidden">
              <div className="p-3.5 border-b border-card-border flex justify-between items-center">
                <div className="flex items-center gap-2">
                  <BellRing className="w-4 h-4 text-orange-500" />
                  <h3 className="text-sm font-bold text-foreground">Market Alerts</h3>
                  {unreadCount > 0 && (
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-danger/10 text-danger">
                      {unreadCount} new
                    </span>
                  )}
                </div>
                {unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllRead}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    Mark read
                  </button>
                )}
              </div>

              {pushPerm !== "granted" && webPushEnabled && (
                <div className="px-3.5 py-2 bg-primary/5 border-b border-card-border flex items-center justify-between gap-2">
                  <span className="text-[10px] text-muted">
                    Enable browser push for instant BTC alerts
                  </span>
                  <button
                    type="button"
                    onClick={handleEnableBrowserPush}
                    className="px-2 py-1 rounded bg-primary text-white text-[10px] font-bold cursor-pointer hover:bg-primary-hover shrink-0"
                  >
                    Enable Push
                  </button>
                </div>
              )}

              <div className="max-h-[320px] overflow-y-auto custom-scrollbar">
                {notifications.length > 0 ? (
                  notifications.map((notif) => (
                    <div
                      key={notif._id}
                      onClick={() => void handleAlertClick(notif)}
                      className={`p-3.5 hover:bg-card-border/30 cursor-pointer transition-colors border-b border-card-border last:border-0 ${
                        !notif.isRead ? "bg-primary/5" : ""
                      }`}
                    >
                      <div className="flex justify-between items-center gap-2 mb-1">
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded border inline-flex items-center gap-1 ${
                            notif.impactLevel === "HIGH IMPACT"
                              ? "bg-danger/10 text-danger border-danger/20"
                              : "bg-orange-500/10 text-orange-500 border-orange-500/20"
                          }`}
                        >
                          <AlertTriangle className="w-2.5 h-2.5" />
                          {notif.impactLevel}
                        </span>
                        <span className="text-[10px] text-muted whitespace-nowrap">
                          {new Date(notif.publishedAt || notif.createdAt).toLocaleTimeString([], {
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <h4 className="text-xs font-semibold text-foreground line-clamp-2 mb-1">
                        {notif.title}
                      </h4>
                      <div className="flex items-center justify-between text-[10px] text-muted">
                        <span>
                          {notif.predictedDirection} ({notif.estimatedPriceChangePct})
                        </span>
                        <span>{notif.confidence}% conf.</span>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="p-6 text-center text-xs text-muted">
                    No active market alerts right now
                  </div>
                )}
              </div>

              <div className="p-2.5 border-t border-card-border bg-background/50 flex items-center justify-between">
                <Link
                  href="/dashboard/alerts"
                  onClick={() => setShowNotifications(false)}
                  className="text-[11px] font-bold text-primary hover:underline inline-flex items-center gap-1"
                >
                  <span>Open Alerts Console</span>
                  <ExternalLink className="w-3 h-3" />
                </Link>
                <Link
                  href="/dashboard/settings"
                  onClick={() => setShowNotifications(false)}
                  className="text-[11px] font-medium text-muted hover:text-foreground"
                >
                  Preferences
                </Link>
              </div>
            </div>
          </>
        )}
      </div>

      <Link
        href="/dashboard/settings"
        title="Account Settings"
        className="w-9 h-9 rounded-full bg-card border border-card-border flex items-center justify-center hover:bg-card-border transition-colors overflow-hidden shrink-0"
      >
        {session?.user?.image ? (
          <img
            src={session.user.image}
            alt="User"
            className="w-full h-full object-cover"
          />
        ) : (
          <UserIcon className="w-5 h-5 text-muted" />
        )}
      </Link>
    </div>
  );
}
