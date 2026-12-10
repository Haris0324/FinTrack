"use client";
import { confirmDialog } from "@/components/ui/ConfirmDialog";

import DashboardLayout from "@/components/layout/DashboardLayout";
import {
  BellRing,
  Target,
  Clock,
  Settings2,
  Bell,
  AlertTriangle,
  ShieldAlert,
  TrendingUp,
  TrendingDown,
  X,
  Check,
  CheckCheck,
  Loader2,
  Send,
  Layers,
  ExternalLink,
  Mail,
  RotateCcw,
  Sparkles,
  Moon,
} from "lucide-react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { useTheme } from "@/components/providers/ThemeProvider";
import toast from "react-hot-toast";
import WhatsAppChannelCard from "@/components/notifications/WhatsAppChannelCard";
import {
  ALL_MONITORED_TOPICS,
  BatchingMode,
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationPreferences,
} from "@/lib/notifications";
import {
  requestAndSyncWebPushPermission,
  disableWebPushOnThisDevice,
  showBrowserAlertNotification,
} from "@/lib/web-push-client";

const PAGE_SIZE = 10;

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function quietHourZones(current?: string): string[] {
  const common = ["UTC", "Asia/Karachi", "Asia/Dubai", "Asia/Kolkata", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
  const list = [browserTimeZone(), current || "UTC", ...common];
  return Array.from(new Set(list.filter(Boolean)));
}

interface AlertItem {
  _id: string;
  articleId?: string;
  title: string;
  source: string;
  link?: string;
  sentiment: string;
  confidence: number;
  predictedDirection: string;
  estimatedPriceChangePct: string;
  impactLevel: "HIGH IMPACT" | "MEDIUM IMPACT" | "LOW IMPACT";
  priority: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  topic: string;
  channelsDispatched: string[];
  deliveryMode: "immediate" | "batched" | "quiet_queued";
  digestSent: boolean;
  isRead: boolean;
  isDismissed: boolean;
  priceAtAlert?: number | null;
  historicalSimilarity?: string;
  whatsappMessage?: string;
  publishedAt: string;
}

export default function PredictionsAlerts() {
  const { isDark } = useTheme();
  const [loading, setLoading] = useState(true);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [flushingDigest, setFlushingDigest] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [testingPush, setTestingPush] = useState(false);

  const [showConfig, setShowConfig] = useState(false);
  const [timeframe, setTimeframe] = useState<"24h" | "48h" | "7d">("24h");
  const [alertFilter, setAlertFilter] = useState<
    "ALL" | "HIGH IMPACT" | "MEDIUM IMPACT" | "BATCHED"
  >("ALL");

  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [selectedAlert, setSelectedAlert] = useState<AlertItem | null>(null);
  const [stats, setStats] = useState<any>({
    liveBtcPrice: null,
    prediction24hPct: null,
    prediction48hPct: null,
    prediction7dPct: null,
    targetPrice24h: null,
    targetPrice48h: null,
    targetPrice7d: null,
    avgConfidence: null,
    activeAlertsCount: 0,
    highImpactActiveCount: 0,
    unreadCount: 0,
    batchedQueueCount: 0,
    avgResponseSec: null,
    overallSentiment: null,
  });
  const [categoryImpacts, setCategoryImpacts] = useState<any[]>([]);
  const [categoryArticles, setCategoryArticles] = useState(0);
  const [page, setPage] = useState<{ total: number; hasMore: boolean }>({ total: 0, hasMore: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [predictionSeries, setPredictionSeries] = useState<any>({
    "24h": [],
    "48h": [],
    "7d": [],
  });
  const [prefs, setPrefs] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFERENCES
  );
  // Snapshot of the preferences stored on the server, to show "unsaved changes".
  const [savedPrefsJson, setSavedPrefsJson] = useState("");
  const prefsDirty = savedPrefsJson !== "" && JSON.stringify(prefs) !== savedPrefsJson;
  const [whatsappStatus, setWhatsappStatus] = useState({
    phone: "",
    phoneVerified: false,
    whatsappOptIn: false,
    channelEnabled: true,
    channelName: "FinTrack Official BTC Signals",
    channelUrl: "",
  });

  const prefsDirtyRef = useRef(false);
  useEffect(() => {
    prefsDirtyRef.current = prefsDirty;
  }, [prefsDirty]);

  const loadAlertsData = useCallback(async () => {
    try {
      const res = await fetch(`/api/alerts?limit=${PAGE_SIZE}&filter=${encodeURIComponent(alertFilter)}`, { cache: "no-store" });
      if (!res.ok) throw new Error("Failed to load alerts");
      const data = await res.json();
      if (data.success) {
        setAlerts(data.alerts || []);
        if (data.page) setPage({ total: data.page.total, hasMore: data.page.hasMore });
        if (typeof data.categoryArticles === "number") setCategoryArticles(data.categoryArticles);
        if (data.stats) setStats(data.stats);
        if (data.categoryImpacts) setCategoryImpacts(data.categoryImpacts);
        if (data.predictionSeries) setPredictionSeries(data.predictionSeries);
        if (data.preferences && !prefsDirtyRef.current) {
          setPrefs(data.preferences);
          setSavedPrefsJson(JSON.stringify(data.preferences));
        }
        if (data.whatsappStatus) setWhatsappStatus(data.whatsappStatus);
      }
    } catch (err) {
      console.error(err);
      toast.error("Could not load real-time alerts");
    } finally {
      setLoading(false);
    }
  }, [alertFilter]);

  useEffect(() => {
    void loadAlertsData();
  }, [loadAlertsData]);

  const loadMoreAlerts = async () => {
    setLoadingMore(true);
    try {
      const res = await fetch(
        `/api/alerts?limit=${PAGE_SIZE}&skip=${alerts.length}&filter=${encodeURIComponent(alertFilter)}&pageOnly=1`,
        { cache: "no-store" }
      );
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Failed");
      setAlerts((prev) => {
        const seen = new Set(prev.map((a) => a._id));
        return [...prev, ...(data.alerts || []).filter((a: AlertItem) => !seen.has(a._id))];
      });
      setPage({ total: data.page.total, hasMore: data.page.hasMore });
    } catch {
      toast.error("Could not load more alerts");
    } finally {
      setLoadingMore(false);
    }
  };

  const dismissAlert = async (alertId: string) => {
    setAlerts((prev) => prev.filter((a) => a._id !== alertId));
    setPage((p) => ({ ...p, total: Math.max(0, p.total - 1) }));
    setStats((st: typeof stats) => ({ ...st, activeAlertsCount: Math.max(0, (st.activeAlertsCount || 0) - 1) }));
    if (selectedAlert?._id === alertId) setSelectedAlert(null);
    try {
      const res = await fetch("/api/alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "dismiss", alertId }),
      });
      if (res.ok) {
        toast.success("Alert dismissed");
      } else {
        toast.error("Failed to dismiss alert");
        void loadAlertsData();
      }
    } catch {
      toast.error("Failed to dismiss alert");
    }
  };

  const markAlertRead = async (alertId: string) => {
    setAlerts((prev) =>
      prev.map((a) => (a._id === alertId ? { ...a, isRead: true } : a))
    );
    setStats((st: typeof stats) => ({ ...st, unreadCount: Math.max(0, (st.unreadCount || 0) - 1) }));
    try {
      await fetch("/api/alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "markRead", alertId }),
      });
    } catch {}
  };

  const markAllRead = async () => {
    setAlerts((prev) => prev.map((a) => ({ ...a, isRead: true })));
    try {
      const res = await fetch("/api/alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "markAllRead" }),
      });
      if (!res.ok) throw new Error();
      setStats((st: typeof stats) => ({ ...st, unreadCount: 0 }));
      toast.success("All alerts marked as read");
    } catch {
      toast.error("Failed to update alerts");
    }
  };

  const restoreDismissed = async () => {
    try {
      const res = await fetch("/api/alerts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restoreAll" }),
      });
      if (res.ok) {
        toast.success("Restored dismissed alerts");
        void loadAlertsData();
      }
    } catch {
      toast.error("Failed to restore alerts");
    }
  };

  const handleSavePreferences = async () => {
    setSavingPrefs(true);
    try {
      const res = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ preferences: prefs }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to save alert settings");
        return;
      }
      setPrefs(data.preferences);
      setSavedPrefsJson(JSON.stringify(data.preferences));
      prefsDirtyRef.current = false;
      toast.success("Alert preferences saved to profile!");
      setShowConfig(false);
      void loadAlertsData();
    } catch {
      toast.error("Could not save settings");
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleResetDefaults = async () => {
    setSavingPrefs(true);
    try {
      const res = await fetch("/api/notifications/preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset" }),
      });
      const data = await res.json();
      if (res.ok) {
        setPrefs(data.preferences);
        setSavedPrefsJson(JSON.stringify(data.preferences));
        prefsDirtyRef.current = false;
        toast.success("Reset alert preferences to default");
        void loadAlertsData();
      }
    } catch {
      toast.error("Failed to reset preferences");
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleEnableWebPush = async (nextVal: boolean) => {
    if (nextVal) {
      const result = await requestAndSyncWebPushPermission();
      if (result.granted) {
        setPrefs((p) => ({ ...p, channels: { ...p.channels, webPush: true } }));
        toast.success("Browser Web Push notifications enabled!");
      } else {
        setPrefs((p) => ({ ...p, channels: { ...p.channels, webPush: false } }));
        toast.error("Browser notification permission denied or blocked");
      }
    } else {
      setPrefs((p) => ({ ...p, channels: { ...p.channels, webPush: false } }));
      await disableWebPushOnThisDevice();
      toast.success("Web Push turned off for this browser");
    }
  };

  const handleTestWebPush = async () => {
    setTestingPush(true);
    try {
      const perm = await requestAndSyncWebPushPermission();
      if (!perm.granted) {
        toast.error("Please allow notifications in your browser address bar");
        return;
      }
      // Real end-to-end test: the server signs and sends a Web Push through the
      // browser vendor's push service to every device you enabled.
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send_test", channel: "web_push" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.delivered > 0) {
        toast.success(data.message || "Server push sent — check your notifications");
        return;
      }
      const shown = await showBrowserAlertNotification({
        title: "FinTrack High-Impact BTC Alert (local test)",
        body: "Notifications are allowed in this browser. Server push is not available yet.",
        url: "/dashboard/alerts",
      });
      toast.error(
        (data.error || data.message || "Server push failed") +
          (shown ? " — showed a local test notification instead." : "")
      );
    } finally {
      setTestingPush(false);
    }
  };

  const handleTestEmail = async () => {
    setTestingEmail(true);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "send_test", channel: "email" }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message || "Test email dispatched!");
      } else {
        toast.error(data.error || "Could not send test email");
      }
    } catch {
      toast.error("Failed to send test email");
    } finally {
      setTestingEmail(false);
    }
  };

  const handleFlushDigest = async () => {
    setFlushingDigest(true);
    try {
      const res = await fetch("/api/alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "trigger_digest" }),
      });
      const data = await res.json();
      if (res.ok) {
        toast.success(data.message || "Batched digest processed!");
        void loadAlertsData();
      } else {
        toast.error(data.error || "Failed to process digest");
      }
    } catch {
      toast.error("Error triggering batch digest");
    } finally {
      setFlushingDigest(false);
    }
  };

  const toggleTopic = (topic: string) => {
    setPrefs((prev) => {
      const exists = prev.monitoredTopics.includes(topic);
      const nextTopics = exists
        ? prev.monitoredTopics.filter((t) => t !== topic)
        : [...prev.monitoredTopics, topic];
      return {
        ...prev,
        monitoredTopics: nextTopics.length > 0 ? nextTopics : [topic],
      };
    });
  };

  const filteredAlerts = useMemo(() => {
    return alerts.filter((a) => {
      if (alertFilter === "HIGH IMPACT") return a.impactLevel === "HIGH IMPACT";
      if (alertFilter === "MEDIUM IMPACT") return a.impactLevel === "MEDIUM IMPACT";
      if (alertFilter === "BATCHED") return a.deliveryMode === "batched";
      return true;
    });
  }, [alerts, alertFilter]);

  const chartData = useMemo(
    () => predictionSeries[timeframe] || [],
    [predictionSeries, timeframe]
  );

  const selectedTargetPrice =
    timeframe === "24h"
      ? stats.targetPrice24h
      : timeframe === "48h"
      ? stats.targetPrice48h
      : stats.targetPrice7d;
  const selectedPredPct =
    timeframe === "24h" ? stats.prediction24hPct : timeframe === "48h" ? stats.prediction48hPct : stats.prediction7dPct;
  const usdOrDash = (v: unknown) => (typeof v === "number" && v > 0 ? `$${v.toLocaleString()}` : "—");

  const formatTimeAgo = (iso?: string) => {
    if (!iso) return "Just now";
    const diffMs = Date.now() - new Date(iso).getTime();
    const mins = Math.max(0, Math.floor(diffMs / 60000));
    if (mins < 60) return `${mins} min ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ${mins % 60}m ago`;
    return `${Math.floor(hours / 24)}d ago`;
  };

  const isNegativePred = String((timeframe === "24h" ? stats.prediction24hPct : timeframe === "48h" ? stats.prediction48hPct : stats.prediction7dPct) || "").startsWith("-");

  return (
    <DashboardLayout>
      <div className="flex flex-col gap-6 max-w-[1600px] mx-auto">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-foreground mb-0.5">
              <span className="text-gradient">Predictions & Alerts</span>
            </h2>
            <p className="text-xs text-muted">
              Real-time prioritized alerts across Web Push, Email & Official WhatsApp Channel
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {stats.batchedQueueCount > 0 && (
              <button
                type="button"
                disabled={flushingDigest}
                onClick={handleFlushDigest}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-card border border-card-border text-foreground text-xs font-semibold rounded-xl hover:bg-card-border/60 transition-colors cursor-pointer disabled:opacity-50"
              >
                {flushingDigest ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                ) : (
                  <Layers className="w-3.5 h-3.5 text-primary" />
                )}
                <span>Flush Digest ({stats.batchedQueueCount})</span>
              </button>
            )}

            <button
              type="button"
              onClick={async () => {
                if (showConfig && prefsDirty && !(await confirmDialog({ title: "Discard changes?", message: "You have unsaved alert settings. Close without saving?", confirmLabel: "Discard", tone: "danger" }))) return;
                setShowConfig(!showConfig);
              }}
              className="flex items-center gap-2 px-4 py-2 bg-orange-500 text-white text-xs font-bold rounded-xl hover:bg-orange-600 transition-colors shadow-lg shadow-orange-500/20 cursor-pointer"
            >
              <Settings2 className="w-4 h-4" />
              <span>{showConfig ? "Close Settings" : "Configure Alerts"}</span>
            </button>
          </div>
        </div>

        {/* Top Stats Cards (Live Database Driven) */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-xl bg-card border border-card-border group hover:border-success/30 transition-colors">
            <div className="flex items-start justify-between mb-3">
              <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${isNegativePred ? "bg-danger/10" : "bg-success/10"}`}>
                {isNegativePred ? (
                  <TrendingDown className="w-4 h-4 text-danger" />
                ) : (
                  <TrendingUp className="w-4 h-4 text-success" />
                )}
              </div>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-background border border-card-border text-muted">
                Live BTC: {usdOrDash(stats.liveBtcPrice)}
              </span>
            </div>
            <div>
              <p className="text-[10px] font-medium text-muted mb-1">24h Prediction</p>
              <h3 className={`text-xl font-bold ${isNegativePred ? "text-danger" : "text-success"}`}>
                {stats.prediction24hPct ?? "—"}
              </h3>
              <p className="text-[9px] text-muted mt-1">
                Target: {usdOrDash(stats.targetPrice24h)} · avg of {stats.outlookSignals ?? 0} model signals
              </p>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-card border border-card-border group hover:border-orange-500/30 transition-colors">
            <div className="flex items-start justify-between mb-3">
              <div className="w-8 h-8 rounded-lg bg-orange-500/10 flex items-center justify-center">
                <Target className="w-4 h-4 text-orange-500" />
              </div>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-background border border-card-border text-muted">
                Min Filter: {prefs.minConfidence}%
              </span>
            </div>
            <div>
              <p className="text-[10px] font-medium text-muted mb-1">Avg FinBERT Confidence</p>
              <h3 className="text-xl font-bold text-foreground">{stats.avgConfidence ? `${stats.avgConfidence}%` : "—"}</h3>
              <p className="text-[9px] text-muted mt-1">Real-time NLP score calibration</p>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-card border border-card-border group hover:border-danger/30 transition-colors">
            <div className="flex items-start justify-between mb-3">
              <div className="w-8 h-8 rounded-lg bg-danger/10 flex items-center justify-center">
                <Bell className="w-4 h-4 text-danger" />
              </div>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-danger/10 text-danger border border-danger/20">
                {stats.unreadCount} unread
              </span>
            </div>
            <div>
              <p className="text-[10px] font-medium text-muted mb-1">Active Alerts</p>
              <h3 className="text-xl font-bold text-foreground">{stats.activeAlertsCount}</h3>
              <p className="text-[9px] text-danger mt-1">
                {stats.highImpactActiveCount} high impact • {stats.batchedQueueCount} batched
              </p>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-card border border-card-border group hover:border-blue-500/30 transition-colors">
            <div className="flex items-start justify-between mb-3">
              <div className="w-8 h-8 rounded-lg bg-blue-500/10 flex items-center justify-center">
                <Clock className="w-4 h-4 text-blue-500" />
              </div>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                  whatsappStatus.phoneVerified
                    ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                    : "bg-amber-500/10 text-amber-500 border-amber-500/20"
                }`}
              >
                {whatsappStatus.phoneVerified ? "WA Unlocked" : "WA Locked"}
              </span>
            </div>
            <div>
              <p className="text-[10px] font-medium text-muted mb-1">Avg Pipeline Response</p>
              <h3 className="text-xl font-bold text-foreground">{stats.avgResponseSec ?? "—"}</h3>
              <p className="text-[9px] text-muted mt-1">Scraping to alert dispatch</p>
            </div>
          </div>
        </div>

        {/* Configurable Alert Preferences Drawer (FE-2, FE-3, FE-4 & WhatsApp Channel) */}
        {showConfig && (
          <div className="p-6 rounded-xl bg-card border border-card-border flex flex-col gap-6 animate-in slide-in-from-top-4 duration-300 shadow-lg">
            <div className="flex items-center justify-between border-b border-card-border/50 pb-4">
              <div>
                <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-orange-500" />
                  Alert & Multi-Channel Preferences
                </h3>
                <p className="text-xs text-muted mt-0.5">
                  Customize thresholds, notification channels, monitored topics, content fields, and fatigue-reducing batching
                </p>
              </div>
              <button
                type="button"
                onClick={async () => { if (prefsDirty && !(await confirmDialog({ title: "Discard changes?", message: "You have unsaved alert settings. Close without saving?", confirmLabel: "Discard", tone: "danger" }))) return; setShowConfig(false); }}
                className="p-1.5 hover:bg-card-border/50 rounded-lg transition-colors cursor-pointer"
              >
                <X className="w-4 h-4 text-muted" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              {/* Left Column: Thresholds, Topics, Content Config */}
              <div className="space-y-6">
                <div>
                  <h4 className="text-xs font-bold text-muted uppercase tracking-wider mb-4">
                    1. Impact Priority Tiers (FE-1)
                  </h4>
                  <div className="space-y-3">
                    {[
                      {
                        key: "high" as const,
                        label: "High Impact Events",
                        desc: "Predicted move > 2% — Immediate priority alert",
                        icon: AlertTriangle,
                        color: "text-danger",
                      },
                      {
                        key: "medium" as const,
                        label: "Medium Impact Events",
                        desc: "Predicted move 0.5% – 2% — Configurable batching",
                        icon: AlertTriangle,
                        color: "text-orange-500",
                      },
                      {
                        key: "low" as const,
                        label: "Low Impact Events",
                        desc: "Predicted move < 0.5% — Digest summary only",
                        icon: ShieldAlert,
                        color: "text-blue-500",
                      },
                    ].map((tier) => {
                      const active = prefs.impactLevels[tier.key];
                      return (
                        <button
                          key={tier.key}
                          type="button"
                          onClick={() =>
                            setPrefs((p) => ({
                              ...p,
                              impactLevels: {
                                ...p.impactLevels,
                                [tier.key]: !active,
                              },
                            }))
                          }
                          className="w-full flex items-center justify-between p-3 rounded-xl border border-card-border bg-background/50 hover:bg-card-border/20 transition-colors cursor-pointer text-left"
                        >
                          <div className="flex items-center gap-3">
                            <div className="w-8 h-8 rounded-lg bg-card-border/40 flex items-center justify-center">
                              <tier.icon className={`w-4 h-4 ${tier.color}`} />
                            </div>
                            <div>
                              <p className="text-sm font-bold text-foreground">{tier.label}</p>
                              <p className="text-[10px] text-muted">{tier.desc}</p>
                            </div>
                          </div>
                          <div
                            className={`w-10 h-5 rounded-full relative transition-colors ${
                              active ? "bg-orange-500" : "bg-card-border"
                            }`}
                          >
                            <div
                              className={`absolute top-1 w-3 h-3 bg-white rounded-full transition-all ${
                                active ? "right-1" : "left-1"
                              }`}
                            />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Confidence Threshold */}
                <div className="p-4 rounded-xl border border-card-border bg-background/50">
                  <div className="flex justify-between items-center mb-2">
                    <p className="text-sm font-bold text-foreground">Minimum Confidence</p>
                    <span className="text-sm font-bold text-orange-500">
                      {prefs.minConfidence}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min="50"
                    max="95"
                    value={prefs.minConfidence}
                    onChange={(e) =>
                      setPrefs((p) => ({
                        ...p,
                        minConfidence: parseInt(e.target.value, 10),
                      }))
                    }
                    className="w-full h-1.5 bg-card-border rounded-full appearance-none cursor-pointer accent-orange-500"
                  />
                  <div className="flex justify-between mt-1.5 text-[10px] text-muted font-medium">
                    <span>50% (More alerts)</span>
                    <span>70% (Balanced)</span>
                    <span>95% (Strict)</span>
                  </div>
                </div>

                {/* Monitored Topics (FE-3) */}
                <div>
                  <h4 className="text-xs font-bold text-muted uppercase tracking-wider mb-3">
                    2. Monitored Topics (FE-3)
                  </h4>
                  <div className="flex flex-wrap gap-2">
                    {ALL_MONITORED_TOPICS.map((topic) => {
                      const selected = prefs.monitoredTopics.includes(topic);
                      return (
                        <button
                          key={topic}
                          type="button"
                          onClick={() => toggleTopic(topic)}
                          className={`px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
                            selected
                              ? "bg-primary/15 border-primary text-primary"
                              : "bg-background border-card-border text-muted hover:text-foreground"
                          }`}
                        >
                          {selected ? `✓ ${topic}` : topic}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Alert Content Fields (FE-2) */}
                <div>
                  <h4 className="text-xs font-bold text-muted uppercase tracking-wider mb-3">
                    3. Configurable Alert Content (FE-2)
                  </h4>
                  <div className="grid grid-cols-2 gap-2.5">
                    {[
                      { key: "includeHeadline" as const, label: "News Headline" },
                      { key: "includeSentiment" as const, label: "FinBERT Sentiment" },
                      { key: "includePredictedImpact" as const, label: "XGBoost Impact %" },
                      { key: "includeConfidence" as const, label: "Confidence Score" },
                    ].map((cf) => {
                      const checked = prefs.contentConfig[cf.key];
                      return (
                        <button
                          key={cf.key}
                          type="button"
                          onClick={() =>
                            setPrefs((p) => ({
                              ...p,
                              contentConfig: {
                                ...p.contentConfig,
                                [cf.key]: !checked,
                              },
                            }))
                          }
                          className={`flex items-center gap-2 p-2.5 rounded-lg border text-xs font-medium cursor-pointer transition-colors ${
                            checked
                              ? "bg-primary/10 border-primary/40 text-foreground"
                              : "bg-background border-card-border text-muted"
                          }`}
                        >
                          <div
                            className={`w-4 h-4 rounded flex items-center justify-center ${
                              checked ? "bg-primary text-white" : "border border-card-border"
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </div>
                          <span>{cf.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Right Column: Multi-Channel Delivery (Web Push, Email, WhatsApp) & Batching/Quiet Hours */}
              <div className="space-y-6">
                <div>
                  <h4 className="text-xs font-bold text-muted uppercase tracking-wider mb-4">
                    4. Delivery Channels (FE-2 & WhatsApp Channel)
                  </h4>
                  <div className="space-y-3">
                    {/* Web Push */}
                    <div className="p-3.5 rounded-xl border border-card-border bg-background/50 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                          <Bell className="w-4 h-4 text-primary" />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-foreground">Web Push Notifications</p>
                          <p className="text-[10px] text-muted">Instant browser alerts via Service Worker</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={testingPush}
                          onClick={handleTestWebPush}
                          className="px-2.5 py-1 rounded-md bg-card border border-card-border text-[11px] font-semibold text-foreground hover:bg-card-border/60 cursor-pointer"
                        >
                          {testingPush ? "..." : "Test Push"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEnableWebPush(!prefs.channels.webPush)}
                          className={`w-10 h-5 rounded-full relative transition-colors cursor-pointer ${
                            prefs.channels.webPush ? "bg-orange-500" : "bg-card-border"
                          }`}
                        >
                          <div
                            className={`absolute top-1 w-3 h-3 bg-white rounded-full transition-all ${
                              prefs.channels.webPush ? "right-1" : "left-1"
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    {/* Email Alerts */}
                    <div className="p-3.5 rounded-xl border border-card-border bg-background/50 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-blue-500/10 flex items-center justify-center">
                          <Mail className="w-4 h-4 text-blue-500" />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-foreground">Email Alerts & Digests</p>
                          <p className="text-[10px] text-muted">SMTP delivery for high impact & batched summaries</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={testingEmail}
                          onClick={handleTestEmail}
                          className="px-2.5 py-1 rounded-md bg-card border border-card-border text-[11px] font-semibold text-foreground hover:bg-card-border/60 cursor-pointer"
                        >
                          {testingEmail ? "Sending..." : "Test Email"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPrefs((p) => ({
                              ...p,
                              channels: { ...p.channels, email: !p.channels.email },
                            }))
                          }
                          className={`w-10 h-5 rounded-full relative transition-colors cursor-pointer ${
                            prefs.channels.email ? "bg-orange-500" : "bg-card-border"
                          }`}
                        >
                          <div
                            className={`absolute top-1 w-3 h-3 bg-white rounded-full transition-all ${
                              prefs.channels.email ? "right-1" : "left-1"
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    {/* WhatsApp Official Channel Gatekeeper & Redirect */}
                    <WhatsAppChannelCard
                      phone={whatsappStatus.phone}
                      phoneVerified={whatsappStatus.phoneVerified}
                      whatsappOptIn={whatsappStatus.whatsappOptIn}
                      channelEnabled={whatsappStatus.channelEnabled}
                      channelName={whatsappStatus.channelName}
                      channelUrl={whatsappStatus.channelUrl}
                      isEnabledInPrefs={prefs.channels.whatsapp}
                      onToggleChannelPref={(val) =>
                        setPrefs((p) => ({
                          ...p,
                          channels: { ...p.channels, whatsapp: val },
                        }))
                      }
                      onVerified={(newPhone) => {
                        setWhatsappStatus((ws) => ({
                          ...ws,
                          phone: newPhone,
                          phoneVerified: true,
                        }));
                        setPrefs((p) => ({
                          ...p,
                          channels: { ...p.channels, whatsapp: true },
                        }));
                      }}
                      onSubscribed={() => {
                        setWhatsappStatus((ws) => ({ ...ws, whatsappOptIn: true }));
                        setPrefs((p) => ({
                          ...p,
                          channels: { ...p.channels, whatsapp: true },
                        }));
                      }}
                    />
                  </div>
                </div>

                {/* Batching & Quiet Hours (FE-3, FE-4) */}
                <div className="p-4 rounded-xl border border-card-border bg-background/50 space-y-4">
                  <div>
                    <h4 className="text-xs font-bold text-muted uppercase tracking-wider mb-2">
                      5. Notification Batching & Timing (FE-4)
                    </h4>
                    <select
                      value={prefs.batchingMode}
                      onChange={(e) =>
                        setPrefs((p) => ({
                          ...p,
                          batchingMode: e.target.value as BatchingMode,
                        }))
                      }
                      className="w-full bg-card border border-card-border rounded-lg px-3 py-2 text-xs text-foreground focus:outline-none focus:border-primary cursor-pointer"
                    >
                      <option value="immediate_high_batch_rest">
                        Prioritized: Immediate High Impact + Batch Medium/Low (Recommended)
                      </option>
                      <option value="all_immediate">
                        All Immediate (Zero delay for all matching news)
                      </option>
                      <option value="hourly_digest">
                        Hourly Digest (Group notifications hourly)
                      </option>
                      <option value="daily_digest">
                        Daily Digest (Single consolidated summary)
                      </option>
                    </select>
                  </div>

                  <div className="pt-3 border-t border-card-border/40 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Moon className="w-4 h-4 text-indigo-400" />
                        <div>
                          <p className="text-xs font-bold text-foreground">Quiet Hours</p>
                          <p className="text-[10px] text-muted">
                            Silence lower-priority pings overnight
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setPrefs((p) => ({
                            ...p,
                            quietHours: {
                              ...p.quietHours,
                              enabled: !p.quietHours.enabled,
                              timezone:
                                !p.quietHours.enabled && (!p.quietHours.timezone || p.quietHours.timezone === "UTC")
                                  ? browserTimeZone()
                                  : p.quietHours.timezone,
                            },
                          }))
                        }
                        className={`w-10 h-5 rounded-full relative transition-colors cursor-pointer ${
                          prefs.quietHours.enabled ? "bg-indigo-500" : "bg-card-border"
                        }`}
                      >
                        <div
                          className={`absolute top-1 w-3 h-3 bg-white rounded-full transition-all ${
                            prefs.quietHours.enabled ? "right-1" : "left-1"
                          }`}
                        />
                      </button>
                    </div>

                    {prefs.quietHours.enabled && (
                      <div className="space-y-2">
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[10px] text-muted mb-1">Start</label>
                            <input
                              type="time"
                              value={prefs.quietHours.start}
                              onChange={(e) =>
                                setPrefs((p) => ({
                                  ...p,
                                  quietHours: { ...p.quietHours, start: e.target.value },
                                }))
                              }
                              className="w-full bg-card border border-card-border rounded-lg px-2.5 py-1.5 text-xs text-foreground"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-muted mb-1">End</label>
                            <input
                              type="time"
                              value={prefs.quietHours.end}
                              onChange={(e) =>
                                setPrefs((p) => ({
                                  ...p,
                                  quietHours: { ...p.quietHours, end: e.target.value },
                                }))
                              }
                              className="w-full bg-card border border-card-border rounded-lg px-2.5 py-1.5 text-xs text-foreground"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-[10px] text-muted mb-1">Time zone</label>
                          <select
                            value={prefs.quietHours.timezone || "UTC"}
                            onChange={(e) =>
                              setPrefs((p) => ({
                                ...p,
                                quietHours: { ...p.quietHours, timezone: e.target.value },
                              }))
                            }
                            className="w-full bg-card border border-card-border rounded-lg px-2.5 py-1.5 text-xs text-foreground cursor-pointer"
                          >
                            {quietHourZones(prefs.quietHours.timezone).map((tz) => (
                              <option key={tz} value={tz}>
                                {tz}
                              </option>
                            ))}
                          </select>
                        </div>
                        <label className="flex items-center gap-2 text-[11px] text-muted cursor-pointer">
                          <input
                            type="checkbox"
                            checked={prefs.quietHours.allowCriticalOverride}
                            onChange={(e) =>
                              setPrefs((p) => ({
                                ...p,
                                quietHours: {
                                  ...p.quietHours,
                                  allowCriticalOverride: e.target.checked,
                                },
                              }))
                            }
                            className="accent-primary"
                          />
                          <span>Still allow Critical High-Impact BTC alerts during quiet hours</span>
                        </label>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 pt-4 border-t border-card-border/40">
              {prefsDirty && (
                <span data-testid="prefs-dirty" className="mr-auto inline-flex items-center gap-1.5 rounded-full border border-orange-500/30 bg-orange-500/10 px-3 py-1 text-[11px] font-semibold text-orange-500">
                  <span className="h-1.5 w-1.5 rounded-full bg-orange-500" /> Unsaved changes — click Save Settings to apply them
                </span>
              )}
              <button
                type="button"
                disabled={savingPrefs}
                onClick={handleResetDefaults}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-muted hover:text-foreground transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset to Default</span>
              </button>
              <button
                type="button"
                disabled={savingPrefs}
                onClick={handleSavePreferences}
                className="px-6 py-2 bg-orange-500 text-white text-xs font-bold rounded-xl hover:bg-orange-600 transition-all shadow-lg shadow-orange-500/20 cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
              >
                {savingPrefs && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{savingPrefs ? "Saving..." : "Save Settings"}</span>
              </button>
            </div>
          </div>
        )}

        {/* Main Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Prediction Chart (Live BTC + XGBoost Curve) */}
          <div className="lg:col-span-2 p-5 rounded-xl bg-card border border-card-border">
            <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-foreground">Price Movement Prediction</h3>
                <p className="text-[10px] text-muted">
                  Live BTC price projected by the confidence-weighted average of the XGBoost 3h estimates published in the selected window (not a guaranteed forecast)
                </p>
              </div>
              <div className="flex shrink-0 p-1 bg-background rounded-lg border border-card-border">
                {(["24h", "48h", "7d"] as const).map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    className={`px-3 py-1 text-[10px] font-bold rounded-md transition-all cursor-pointer ${
                      timeframe === tf
                        ? "bg-orange-500 text-white shadow-md"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            <div className="h-[250px] w-full relative">
              {chartData.length === 0 && (
                <div className="absolute inset-0 z-10 flex items-center justify-center text-xs text-muted">
                  No model predictions in this window yet.
                </div>
              )}
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={chartData}
                  margin={{ top: 10, right: 10, left: -10, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="colorPred" x1="0" y1="0" x2="0" y2="1">
                      <stop
                        offset="5%"
                        stopColor={
                          isNegativePred
                            ? "#EF4444"
                            : isDark
                            ? "#10B981"
                            : "#059669"
                        }
                        stopOpacity={0.22}
                      />
                      <stop
                        offset="95%"
                        stopColor={
                          isNegativePred
                            ? "#EF4444"
                            : isDark
                            ? "#10B981"
                            : "#059669"
                        }
                        stopOpacity={0}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    vertical={true}
                    stroke={isDark ? "#1F2937" : "#E2E8F0"}
                    opacity={0.6}
                  />
                  <XAxis
                    dataKey="time"
                    stroke={isDark ? "#94A3B8" : "#64748B"}
                    fontSize={10}
                    axisLine={false}
                    tickLine={false}
                    dy={10}
                  />
                  <YAxis
                    stroke={isDark ? "#94A3B8" : "#64748B"}
                    fontSize={10}
                    axisLine={false}
                    tickLine={false}
                    domain={["dataMin - 200", "dataMax + 200"]}
                    tickFormatter={(v) => `$${Math.round(v / 1000)}k`}
                  />
                  <Tooltip
                    content={({ active, payload, label }) => {
                      if (active && payload && payload.length) {
                        return (
                          <div className="bg-card border border-card-border p-3 rounded-lg shadow-xl min-w-[130px]">
                            <p className="text-[11px] font-bold text-foreground mb-1">
                              {label}
                            </p>
                            <p
                              className={`text-[11px] font-medium ${
                                isNegativePred ? "text-danger" : "text-success"
                              }`}
                            >
                              Projected: ${Number(payload[0].value).toLocaleString()}
                            </p>
                          </div>
                        );
                      }
                      return null;
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="price"
                    stroke={
                      isNegativePred ? "#EF4444" : isDark ? "#10B981" : "#059669"
                    }
                    strokeWidth={2}
                    strokeDasharray="4 4"
                    fillOpacity={1}
                    fill="url(#colorPred)"
                    isAnimationActive={false}
                    dot={{
                      r: 3,
                      fill: isNegativePred
                        ? "#EF4444"
                        : isDark
                        ? "#10B981"
                        : "#059669",
                      strokeWidth: 0,
                    }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            <div className="mt-8 flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-card-border/30">
              <div className="flex gap-8">
                <div>
                  <p className="text-[10px] text-muted mb-0.5">Live Price:</p>
                  <p className="text-xs font-bold text-foreground">
                    {usdOrDash(stats.liveBtcPrice)}
                  </p>
                </div>
                <div>
                  <p className="text-[10px] text-muted mb-0.5">
                    Predicted ({timeframe}):
                  </p>
                  <p
                    className={`text-xs font-bold ${
                      isNegativePred ? "text-danger" : "text-success"
                    }`}
                  >
                    {usdOrDash(selectedTargetPrice)} ({selectedPredPct ?? "no signals"})
                  </p>
                </div>
              </div>
              <div className="w-full sm:w-48">
                <div className="flex justify-between text-[10px] mb-1.5">
                  <span className="text-muted">Confidence:</span>
                  <span className="text-success font-bold">
                    {stats.avgConfidence ? `${stats.avgConfidence}%` : "—"}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-card-border rounded-full overflow-hidden">
                  <div
                    className="h-full bg-success"
                    style={{ width: `${stats.avgConfidence || 0}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Impact by Category (Live MongoDB Aggregation) */}
          <div className="lg:col-span-1 p-5 rounded-xl bg-card border border-card-border flex flex-col justify-between">
            <div>
              <h3 className="text-sm font-bold text-foreground mb-6">
                Impact by Category
              </h3>
              <div className="space-y-5">
                {categoryImpacts.length === 0 && (
                  <p className="text-xs text-muted">No analysed articles in the live feed yet.</p>
                )}
                {categoryImpacts.map((item) => (
                  <div key={item.name}>
                    <div className="flex justify-between items-center gap-3 text-[11px] mb-2">
                      <span className="text-foreground font-medium min-w-0 truncate">
                        {item.name}{" "}
                        <span className="text-[10px] text-muted">
                          ({item.articles} of {categoryArticles} news)
                        </span>
                      </span>
                      <div className="flex shrink-0 items-center gap-1" title="Average predicted 3-hour move of these articles">
                        {item.netDirection === "BEARISH" ? (
                          <TrendingDown className="w-3 h-3 text-danger" />
                        ) : item.netDirection === "BULLISH" ? (
                          <TrendingUp className="w-3 h-3 text-success" />
                        ) : null}
                        <span className="text-foreground font-bold">
                          {item.avgMovePct === null ? "—" : `±${item.avgMovePct.toFixed(2)}%`}
                        </span>
                      </div>
                    </div>
                    <div className="w-full h-1.5 bg-card-border/50 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[width] duration-700 ${
                          item.netDirection === "BEARISH" ? "bg-danger" : item.netDirection === "BULLISH" ? "bg-success" : "bg-primary"
                        }`}
                        style={{ width: `${item.sharePct}%` }}
                      />
                    </div>
                    <p className="mt-1 text-[10px] text-muted">
                      {item.sharePct}% of articles · {item.predictedUp} predicted up · {item.predictedDown} predicted down
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-8 pt-6 border-t border-card-border/30">
              <h4 className="text-[10px] font-medium text-muted mb-1.5">
                Overall Market Sentiment
              </h4>
              <p
                className={`text-xl font-bold mb-1 ${
                  stats.overallSentiment === "Bullish"
                    ? "text-success"
                    : stats.overallSentiment === "Bearish"
                    ? "text-danger"
                    : "text-foreground"
                }`}
              >
                {stats.overallSentiment ?? "—"}
              </p>
              <p className="text-[10px] text-muted leading-relaxed">
                Majority FinBERT sentiment of the articles in the live feed. Bars show each category&apos;s share of articles; the figure is the average predicted 3-hour move.
              </p>
            </div>
          </div>

          {/* Active Alerts List */}
          <div className="lg:col-span-3 p-5 rounded-xl bg-card border border-card-border">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div className="flex items-center gap-2.5">
                <BellRing className="w-4 h-4 text-orange-500" />
                <h3 className="text-sm font-bold text-foreground">
                  Prioritized Market Alerts
                </h3>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-danger/10 text-danger border border-danger/20">
                  {stats.highImpactActiveCount} High Impact
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(["ALL", "HIGH IMPACT", "MEDIUM IMPACT", "BATCHED"] as const).map(
                  (f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setAlertFilter(f)}
                      className={`px-3 py-1 rounded-full text-[11px] font-semibold border transition-colors cursor-pointer ${
                        alertFilter === f
                          ? "bg-primary border-primary text-white"
                          : "bg-background border-card-border text-muted hover:text-foreground"
                      }`}
                    >
                      {f === "ALL"
                        ? "All"
                        : f === "HIGH IMPACT"
                        ? "High Impact"
                        : f === "MEDIUM IMPACT"
                        ? "Medium"
                        : "Batched Queue"}
                    </button>
                  )
                )}

                {stats.unreadCount > 0 && (
                  <button
                    type="button"
                    onClick={markAllRead}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-[11px] font-semibold bg-card border border-card-border text-foreground hover:bg-card-border/60 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5 text-success" />
                    <span>Mark All Read</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={restoreDismissed}
                  className="px-3 py-1 rounded-full text-[11px] font-semibold text-muted hover:text-foreground border border-transparent hover:border-card-border cursor-pointer"
                >
                  Restore Dismissed
                </button>
              </div>
            </div>

            {loading ? (
              <div className="p-10 flex items-center justify-center gap-2 text-xs text-muted">
                <Loader2 className="w-4 h-4 animate-spin text-primary" />
                <span>Synchronizing alerts from live FinTrack news pipeline...</span>
              </div>
            ) : filteredAlerts.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-semibold text-foreground">
                  No active alerts match your current filter
                </p>
                <p className="text-xs text-muted">
                  Try lowering your confidence filter in &quot;Configure Alerts&quot; or restoring dismissed notifications.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredAlerts.map((alert) => {
                  const isNegMove =
                    String(alert.estimatedPriceChangePct || "").startsWith("-") ||
                    alert.predictedDirection === "BEARISH";
                  return (
                    <div
                      key={alert._id}
                      className={`group p-4 bg-background border rounded-xl hover:bg-card-border/20 transition-all ${
                        !alert.isRead
                          ? "border-primary/40"
                          : "border-card-border/60"
                      }`}
                    >
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {!alert.isRead && (
                              <span
                                className="w-2 h-2 rounded-full bg-primary"
                                title="Unread alert"
                              />
                            )}
                            <AlertTriangle
                              className={`w-3.5 h-3.5 ${
                                alert.impactLevel === "HIGH IMPACT"
                                  ? "text-danger"
                                  : "text-orange-500"
                              }`}
                            />
                            <span
                              className={`text-[9px] font-bold px-2 py-0.5 rounded-full border ${
                                alert.impactLevel === "HIGH IMPACT"
                                  ? "bg-danger/10 text-danger border-danger/20"
                                  : alert.impactLevel === "MEDIUM IMPACT"
                                  ? "bg-orange-500/10 text-orange-500 border-orange-500/20"
                                  : "bg-blue-500/10 text-blue-500 border-blue-500/20"
                              }`}
                            >
                              {alert.impactLevel}
                            </span>
                            <span className="text-[9px] font-semibold px-2 py-0.5 rounded-full bg-card border border-card-border text-muted">
                              {alert.deliveryMode === "batched"
                                ? alert.digestSent
                                  ? "Batched (Sent)"
                                  : "Batched Queue"
                                : alert.deliveryMode === "quiet_queued"
                                ? "Quiet Queued"
                                : "Immediate"}
                            </span>
                            <span className="text-[9px] font-semibold px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                              {alert.topic}
                            </span>
                            <span className="text-[10px] text-muted">
                              {formatTimeAgo(alert.publishedAt)} • {alert.source}
                            </span>
                          </div>

                          <h4 className="text-sm font-bold text-foreground group-hover:text-primary transition-colors">
                            {alert.title}
                          </h4>

                          <div className="flex flex-wrap items-center gap-4">
                            <div className="flex items-center gap-1.5">
                              {isNegMove ? (
                                <TrendingDown className="w-3 h-3 text-danger" />
                              ) : (
                                <TrendingUp className="w-3 h-3 text-success" />
                              )}
                              <span className="text-[10px] text-muted">
                                Prediction:{" "}
                                <strong
                                  className={
                                    isNegMove ? "text-danger" : "text-success"
                                  }
                                >
                                  {alert.predictedDirection} (
                                  {alert.estimatedPriceChangePct})
                                </strong>
                              </span>
                            </div>
                            <span className="text-[10px] text-muted">
                              Sentiment:{" "}
                              <strong className="text-foreground">
                                {alert.sentiment}
                              </strong>
                            </span>
                            <span className="text-[10px] text-muted">
                              Confidence:{" "}
                              <strong className="text-foreground">
                                {alert.confidence}%
                              </strong>
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedAlert(alert);
                              if (!alert.isRead) void markAlertRead(alert._id);
                            }}
                            className="flex-1 md:flex-none px-4 py-1.5 bg-card border border-card-border hover:bg-card-border text-foreground text-[11px] font-bold rounded-lg transition-colors cursor-pointer"
                          >
                            View Details
                          </button>
                          <button
                            type="button"
                            onClick={() => void dismissAlert(alert._id)}
                            className="p-1.5 text-muted hover:text-danger hover:bg-danger/10 rounded-lg transition-all cursor-pointer"
                          >
                            <span className="text-[11px] font-bold px-1">
                              Dismiss
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div className="flex flex-col items-center gap-2 pt-2 sm:flex-row sm:justify-between">
                  <p className="text-[11px] text-muted" data-testid="alerts-count">
                    Showing {filteredAlerts.length} of {page.total} alerts
                  </p>
                  {page.hasMore && (
                    <button
                      type="button"
                      onClick={() => void loadMoreAlerts()}
                      disabled={loadingMore}
                      data-tour="alerts-load-more"
                      className="inline-flex items-center gap-2 rounded-xl border border-card-border bg-card px-4 py-2 text-xs font-semibold text-foreground transition-colors hover:bg-card-border/60 disabled:opacity-60 cursor-pointer"
                    >
                      {loadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" /> : <RotateCcw className="h-3.5 w-3.5 rotate-180 text-primary" />}
                      {loadingMore ? "Loading…" : `Load more news (${page.total - filteredAlerts.length} more)`}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Workable View Details Modal */}
        {selectedAlert && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-background/80 backdrop-blur-sm">
            <div className="bg-card border border-card-border rounded-2xl max-w-xl w-full p-6 shadow-2xl space-y-5 animate-in zoom-in-95 duration-200">
              <div className="flex items-start justify-between gap-4 border-b border-card-border pb-4">
                <div>
                  <span
                    className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full border ${
                      selectedAlert.impactLevel === "HIGH IMPACT"
                        ? "bg-danger/10 text-danger border-danger/20"
                        : "bg-orange-500/10 text-orange-500 border-orange-500/20"
                    }`}
                  >
                    {selectedAlert.impactLevel} • {selectedAlert.priority} PRIORITY
                  </span>
                  <h3 className="text-base font-bold text-foreground mt-2 leading-snug">
                    {selectedAlert.title}
                  </h3>
                  <p className="text-xs text-muted mt-1">
                    {selectedAlert.source} •{" "}
                    {new Date(selectedAlert.publishedAt).toLocaleString()}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close alert details"
                  onClick={() => setSelectedAlert(null)}
                  className="p-1.5 rounded-lg hover:bg-card-border/50 text-muted hover:text-foreground cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-background border border-card-border">
                  <span className="text-[10px] text-muted block">FinBERT Sentiment</span>
                  <span className="font-bold text-foreground">{selectedAlert.sentiment}</span>
                </div>
                <div className="p-3 rounded-xl bg-background border border-card-border">
                  <span className="text-[10px] text-muted block">3h Prediction</span>
                  <span
                    className={`font-bold ${
                      selectedAlert.predictedDirection === "BEARISH"
                        ? "text-danger"
                        : "text-success"
                    }`}
                  >
                    {selectedAlert.predictedDirection} ({selectedAlert.estimatedPriceChangePct})
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-background border border-card-border">
                  <span className="text-[10px] text-muted block">Confidence</span>
                  <span className="font-bold text-foreground">{selectedAlert.confidence}%</span>
                </div>
                <div className="p-3 rounded-xl bg-background border border-card-border">
                  <span className="text-[10px] text-muted block">BTC at Release</span>
                  <span className="font-bold text-foreground">
                    {selectedAlert.priceAtAlert
                      ? `$${Number(selectedAlert.priceAtAlert).toLocaleString()}`
                      : "Not recorded"}
                  </span>
                </div>
              </div>

              {selectedAlert.whatsappMessage && (
                <div>
                  <p className="text-[11px] font-bold text-muted uppercase mb-1.5">
                    Channel Broadcast Message Payload
                  </p>
                  <div className="p-3 rounded-xl bg-background border border-card-border text-[11px] text-foreground whitespace-pre-line font-mono max-h-40 overflow-y-auto">
                    {selectedAlert.whatsappMessage}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-card-border">
                <div className="flex flex-wrap gap-1.5">
                  {selectedAlert.channelsDispatched.map((ch) => (
                    <span
                      key={ch}
                      className="text-[10px] px-2 py-0.5 rounded bg-primary/10 text-primary font-semibold uppercase"
                    >
                      {ch.replace("_", " ")}
                    </span>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  {selectedAlert.link && (
                    <a
                      href={selectedAlert.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-card border border-card-border text-xs font-bold text-foreground hover:bg-card-border/60 transition-colors"
                    >
                      <span>Source Article</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void dismissAlert(selectedAlert._id)}
                    className="px-4 py-2 rounded-xl bg-danger text-white text-xs font-bold hover:bg-red-600 transition-colors cursor-pointer"
                  >
                    Dismiss Alert
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
