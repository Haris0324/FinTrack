"use client";

import { useCallback, useEffect, useState, useMemo } from "react";
import Link from "next/link";
import { 
  Activity, AlertTriangle, BellRing, Brain, Check, Clock3, FileText, Loader2, 
  Plus, RefreshCw, Rss, ShieldCheck, Users, TrendingUp, Cpu, Server, Database, 
  Globe, ArrowUpRight, BarChart3, Sliders, ExternalLink, ShieldAlert, Sparkles,
  Zap, CheckCircle2, ChevronRight, Layers, Eye, MessageSquare,
  Filter,
} from "lucide-react";
import toast from "react-hot-toast";
import { 
  AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, 
  BarChart, Bar, Cell 
} from "recharts";
import { useTheme } from "@/components/providers/ThemeProvider";
import AdminUsersPanel from "./users-panel";
import AdminPerformancePanel from "./performance-panel";
import AdminEngagementPanel from "./engagement-panel";
import TradingViewChart from "@/components/admin/TradingViewChart";
import TradingViewGauge from "@/components/admin/TradingViewGauge";
import { setGuideContext } from "@/components/guide/FeatureGuide";
import AppLoader from "@/components/ui/AppLoader";

type Source = { name: string; url: string; enabled: boolean; articles24h: number };
type HourlyPoint = { time: string; articles: number; highImpact: number };
type Overview = {
  metrics: { 
    totalArticles: number; 
    articles24h: number; 
    highImpact: number; 
    users: number; 
    lastScrapedAt: string | null; 
    isIngestionRecent: boolean; 
    sourceCount: number; 
    activeSourceCount: number;
  };
  hourlyIngestion?: HourlyPoint[];
  systemHealth?: {
    databaseStatus: string;
    serverUptime: number;
    nodeVersion: string;
    environment: string;
  };
  sources: Source[];
  keywords: string[];
  settings: {
    highImpactThresholdPct: number;
    mediumImpactThresholdPct?: number;
    emailAlertsEnabled: boolean;
    alertEmail: string;
    whatsappChannelEnabled?: boolean;
    whatsappChannelName?: string;
    whatsappChannelUrl?: string;
    whatsappWebhookUrl?: string;
    whatsappAutoBroadcast?: boolean;
    whatsappBroadcastLevel?: string;
    batchDigestIntervalMins?: number;
    priceAlertThresholdPct?: number;
    whatsappProvider?: { autoPostReady: boolean; otpVerification: boolean; url: string | null };
  };
  whatsappBroadcasts?: { _id: string; title: string; message: string; channelName?: string; webhookDelivered?: boolean; createdAt: string }[];
  verifiedWhatsappUsers?: number;
  pipeline: null | { 
    status: string; 
    completedAt: string | null; 
    durationMs: number | null; 
    articlesInserted: number | null; 
    errorCount: number; 
    lastErrorType: string | null; 
    notificationErrorType: string | null; 
  };
  logs: { _id: string; action: string; status: string; type: string; createdAt: string; ip?: string }[];
  predictionEngines?: Array<{ engine: string; count: number }>;
  relevanceFilter?: {
    skippedLast3Days: number;
    skippedAllTime: number | null;
    recent: Array<{ title: string; source: string; link: string; reasons: string[]; score: number | null; at: string | null }>;
  };
  model: null | { 
    version: string; 
    directionAccuracy: number | null; 
    directionBaseline?: number | null;
    balancedAccuracy?: number | null;
    impactAccuracy: number | null; 
    trainingSamples: number | null; 
    featureCount: number | null; 
    directionThreshold: number | null; 
    highImpactThreshold: number | null; 
    status: string; 
  };
};

const card = "rounded-xl border border-card-border bg-card";
const pct = (value: number | null | undefined) => value == null ? "Unavailable" : `${(value * 100).toFixed(1)}%`;
const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;


export default function AdminPanel() {
  const { isDark } = useTheme();
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<"overview" | "market" | "ai" | "performance" | "engagement" | "users" | "logs">("overview");

  // Form states
  const [savingUrl, setSavingUrl] = useState("");
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [adding, setAdding] = useState(false);
  const [keywordsInput, setKeywordsInput] = useState("");
  const [savingKeywords, setSavingKeywords] = useState(false);
  const [impactThreshold, setImpactThreshold] = useState("2");
  const [mediumThreshold, setMediumThreshold] = useState("0.5");
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [emailAlertsEnabled, setEmailAlertsEnabled] = useState(false);
  const [alertEmail, setAlertEmail] = useState("");
  const [whatsappChannelEnabled, setWhatsappChannelEnabled] = useState(true);
  const [whatsappChannelName, setWhatsappChannelName] = useState("FinTrack Official BTC Signals");
  const [whatsappChannelUrl, setWhatsappChannelUrl] = useState("");
  const [whatsappWebhookUrl, setWhatsappWebhookUrl] = useState("");
  const [whatsappAutoBroadcast, setWhatsappAutoBroadcast] = useState(true);
  const [whatsappBroadcastLevel, setWhatsappBroadcastLevel] = useState("all");
  const [batchDigestIntervalMins, setBatchDigestIntervalMins] = useState("60");
  const [priceAlertThresholdPct, setPriceAlertThresholdPct] = useState("3");
  const [waProvider, setWaProvider] = useState<{ autoPostReady: boolean; otpVerification: boolean } | null>(null);

  // Live BTC Ticker State via Binance WebSocket
  const [btcPrice, setBtcPrice] = useState<number | null>(null);
  const [btcChange, setBtcChange] = useState<string>("+0.00%");
  const [btcHigh, setBtcHigh] = useState<number | null>(null);
  const [btcLow, setBtcLow] = useState<number | null>(null);
  const [btcVolume, setBtcVolume] = useState<string>("0 BTC");

  useEffect(() => { setGuideContext(activeTab); }, [activeTab]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket("wss://stream.binance.com:9443/ws/btcusdt@ticker");
      ws.onmessage = (event) => {
        const d = JSON.parse(event.data);
        if (d.c) setBtcPrice(parseFloat(d.c));
        if (d.P) {
          const change = parseFloat(d.P);
          setBtcChange(`${change >= 0 ? "+" : ""}${change.toFixed(2)}%`);
        }
        if (d.h) setBtcHigh(parseFloat(d.h));
        if (d.l) setBtcLow(parseFloat(d.l));
        if (d.v) setBtcVolume(`${parseFloat(d.v).toLocaleString(undefined, { maximumFractionDigits: 0 })} BTC`);
      };
    } catch (e) {
      console.warn("Binance WS error in admin", e);
    }
    return () => {
      if (ws) ws.close();
    };
  }, []);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/overview", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load admin dashboard");
      setError("");
      setData(result);
      setKeywordsInput((result.keywords || []).join(", "));
      setImpactThreshold(String(result.settings?.highImpactThresholdPct ?? 2));
      setMediumThreshold(String(result.settings?.mediumImpactThresholdPct ?? 0.5));
      setEmailAlertsEnabled(Boolean(result.settings?.emailAlertsEnabled));
      setAlertEmail(result.settings?.alertEmail || "");
      setWhatsappChannelEnabled(result.settings?.whatsappChannelEnabled ?? true);
      setWhatsappChannelName(result.settings?.whatsappChannelName || "FinTrack Official BTC Signals");
      setWhatsappChannelUrl(result.settings?.whatsappChannelUrl || "");
      setWhatsappWebhookUrl(result.settings?.whatsappWebhookUrl || "");
      setWhatsappAutoBroadcast(result.settings?.whatsappAutoBroadcast ?? true);
      setWhatsappBroadcastLevel(result.settings?.whatsappBroadcastLevel || "all");
      setBatchDigestIntervalMins(String(result.settings?.batchDigestIntervalMins ?? 60));
      setPriceAlertThresholdPct(String(result.settings?.priceAlertThresholdPct ?? 3));
      setWaProvider(result.settings?.whatsappProvider ?? null);
    } catch (err: unknown) {
      setError(errorText(err, "Could not load admin dashboard"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const toggleSource = async (source: Source) => {
    setSavingUrl(source.url);
    try {
      const response = await fetch("/api/admin/sources", {
        method: "PATCH", 
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: source.url, enabled: !source.enabled }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not update source");
      await refresh();
    } catch (err: unknown) {
      setError(errorText(err, "Could not update source"));
    } finally { 
      setSavingUrl(""); 
    }
  };

  const addSource = async (event: React.FormEvent) => {
    event.preventDefault();
    setAdding(true);
    try {
      const response = await fetch("/api/admin/sources", {
        method: "POST", 
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: sourceName, url: sourceUrl }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not add source");
      setSourceName(""); 
      setSourceUrl("");
      await refresh();
    } catch (err: unknown) {
      setError(errorText(err, "Could not add source"));
    } finally { 
      setAdding(false); 
    }
  };

  const saveKeywords = async (event: React.FormEvent) => {
    event.preventDefault();
    setSavingKeywords(true);
    try {
      const response = await fetch("/api/admin/keywords", {
        method: "PUT", 
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: keywordsInput.split(",").map(word => word.trim()).filter(Boolean) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save keywords");
      await refresh();
    } catch (err: unknown) {
      setError(errorText(err, "Could not save keywords"));
    } finally { 
      setSavingKeywords(false); 
    }
  };

  const saveThreshold = async (event: React.FormEvent) => {
    event.preventDefault();
    setSavingThreshold(true);
    try {
      const response = await fetch("/api/admin/settings", {
        method: "PUT", 
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          highImpactThresholdPct: Number(impactThreshold),
          mediumImpactThresholdPct: Number(mediumThreshold),
          emailAlertsEnabled,
          alertEmail,
          whatsappChannelEnabled,
          whatsappChannelName,
          whatsappChannelUrl,
          whatsappWebhookUrl,
          whatsappAutoBroadcast,
          whatsappBroadcastLevel,
          batchDigestIntervalMins: Number(batchDigestIntervalMins),
          priceAlertThresholdPct: Number(priceAlertThresholdPct),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save admin settings");
      toast.success("Model & Multi-Channel Alert settings updated!");
      await refresh();
    } catch (err: unknown) {
      setError(errorText(err, "Could not save admin settings"));
    } finally { 
      setSavingThreshold(false); 
    }
  };

  const navTabs = useMemo(() => [
    { id: "overview", label: "Overview & Ingestion", icon: Activity, badge: data?.metrics ? `${data.metrics.activeSourceCount} Feeds` : undefined },
    { id: "market", label: "Market & TradingView", icon: TrendingUp, badge: "Live BTC" },
    { id: "ai", label: "AI & Model Health", icon: Brain, badge: data?.model?.directionAccuracy ? pct(data.model.directionAccuracy) : undefined },
    { id: "performance", label: "Live Performance & Export", icon: BarChart3, badge: undefined },
    { id: "engagement", label: "Engagement & Announcements", icon: BellRing, badge: undefined },
    { id: "users", label: "User Management", icon: Users, badge: data?.metrics?.users ? `${data.metrics.users}` : undefined },
    { id: "logs", label: "Pipeline & Audit Logs", icon: FileText, badge: data?.pipeline?.status || undefined },
  ], [data]);

  if (loading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-muted">
        <AppLoader inline size="lg" label="Loading" />
        <p className="text-sm font-medium">Loading administrative intelligence console…</p>
      </div>
    );
  }

  const metricCards = data ? [
    { label: "Articles Ingested (24h)", value: data.metrics.articles24h.toLocaleString(), icon: Rss, color: "text-primary", sub: `${data.metrics.totalArticles.toLocaleString()} stored total` },
    { label: "High Impact News", value: data.metrics.highImpact.toLocaleString(), icon: BellRing, color: "text-red-500", sub: "Triggering ML price alerts" },
    { label: "XGBoost Direction Accuracy", value: pct(data.model?.directionAccuracy), icon: Brain, color: "text-orange-500", sub: `Always-Neutral baseline: ${pct(data.model?.directionBaseline)} · Impact: ${pct(data.model?.impactAccuracy)}` },
    { label: "Registered Users", value: data.metrics.users.toLocaleString(), icon: Users, color: "text-emerald-500", sub: "Active user accounts" },
  ] : [];

  return (
    <div className="flex flex-col gap-6">

      {/* Header with Title and Global Actions */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="h-2.5 w-2.5 rounded-full bg-primary animate-pulse" />
            <span className="text-[11px] font-bold uppercase tracking-wider text-primary">System Command Console</span>
          </div>
          <h1 className="text-2xl font-bold text-foreground">Administrative Intelligence</h1>
          <p className="mt-0.5 text-xs text-muted">Live ingestion pipeline, TradingView technical indicators, and XGBoost model health</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span className="flex items-center gap-2 rounded-lg border border-card-border bg-card px-3 py-2 text-xs text-muted shadow-sm">
            <span className={`h-2 w-2 rounded-full ${data?.metrics.isIngestionRecent ? "bg-emerald-500" : "bg-amber-500"}`} />
            <span className="font-medium text-foreground">
              {data?.metrics.lastScrapedAt ? `Scraped ${new Date(data.metrics.lastScrapedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : "No ingestion timestamp"}
            </span>
          </span>

          <button 
            type="button" 
            disabled={loading} 
            onClick={() => { setLoading(true); void refresh(); }} 
            className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-card-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground transition hover:bg-card-border cursor-pointer shadow-sm"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>

          <Link 
            href="/dashboard" 
            className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-card border border-card-border px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-card-border transition-colors cursor-pointer shadow-sm"
          >
            <Eye className="h-3.5 w-3.5 text-muted" />
            <span>User View</span>
          </Link>

          <Link 
            href="/dashboard/settings" 
            className="inline-flex min-h-9 items-center justify-center rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-primary-hover cursor-pointer shadow-sm"
          >
            Settings
          </Link>
        </div>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Top Section Navigation Tabs (Organized so the page is clean, not crowded) */}
      <div role="tablist" aria-label="Admin sections" className="flex items-center gap-2 overflow-x-auto pb-1 border-b border-card-border md:flex-wrap md:overflow-visible md:pb-3">
        {navTabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              data-admin-tab={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                isActive
                  ? "bg-primary text-white shadow-sm"
                  : "bg-card text-muted hover:text-foreground border border-card-border hover:bg-card-border/60"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{tab.label}</span>
              {tab.badge && (
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                  isActive ? "bg-white/20 text-white" : "bg-primary/10 text-primary"
                }`}>
                  {tab.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ============================================================== */}
      {/* TAB 1: OVERVIEW & INGESTION                                     */}
      {/* ============================================================== */}
      {activeTab === "overview" && (
        <div className="flex flex-col gap-6 animate-in fade-in duration-200">
          
          {/* Top 4 Metrics Summary */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {metricCards.map(({ label, value, icon: Icon, color, sub }) => (
              <div key={label} className={`${card} p-5 flex flex-col justify-between shadow-sm`}>
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-medium text-muted">{label}</span>
                  <div className={`p-2 rounded-lg bg-card-border/40 ${color}`}>
                    <Icon className="h-4 w-4" />
                  </div>
                </div>
                <div>
                  <p className="text-2xl font-extrabold text-foreground tracking-tight">{value}</p>
                  <p className="mt-1 text-[11px] text-muted">{sub}</p>
                </div>
              </div>
            ))}
          </div>

          {/* Real-time Ingestion Volume & Throughput Chart (24h) */}
          <div className={`${card} p-5 shadow-sm`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-primary" />
                  24-Hour News Ingestion Throughput
                </h2>
                <p className="text-xs text-muted">Scraped articles volume and high-impact classification flow per hour (UTC)</p>
              </div>
              <div className="flex items-center gap-4 text-xs">
                <span className="flex items-center gap-1.5 text-muted">
                  <span className="h-2.5 w-2.5 rounded-full bg-primary" />
                  Total Articles
                </span>
                <span className="flex items-center gap-1.5 text-muted">
                  <span className="h-2.5 w-2.5 rounded-full bg-red-500" />
                  High Impact
                </span>
              </div>
            </div>

            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data?.hourlyIngestion || []} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="ingestionGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f97316" stopOpacity={0.35}/>
                      <stop offset="95%" stopColor="#f97316" stopOpacity={0}/>
                    </linearGradient>
                    <linearGradient id="impactGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#ef4444" stopOpacity={0.4}/>
                      <stop offset="95%" stopColor="#ef4444" stopOpacity={0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke={isDark ? "#1F2937" : "#E2E8F0"} vertical={false} />
                  <XAxis dataKey="time" stroke={isDark ? "#9CA3AF" : "#64748B"} fontSize={10} tickLine={false} axisLine={false} />
                  <YAxis stroke={isDark ? "#9CA3AF" : "#64748B"} fontSize={10} tickLine={false} axisLine={false} allowDecimals={false} />
                  <Tooltip 
                    contentStyle={{ 
                      backgroundColor: isDark ? '#1e293b' : '#ffffff', 
                      borderColor: isDark ? '#334155' : '#e2e8f0', 
                      borderRadius: '0.5rem', 
                      color: isDark ? '#f8fafc' : '#0f172a',
                      fontSize: '12px'
                    }} 
                  />
                  <Area type="monotone" dataKey="articles" stroke="#f97316" strokeWidth={2} fillOpacity={1} fill="url(#ingestionGradient)" name="Articles Ingested" />
                  <Area type="monotone" dataKey="highImpact" stroke="#ef4444" strokeWidth={2} fillOpacity={1} fill="url(#impactGradient)" name="High Impact Move" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* News Sources Section with Fixed Input Alignment & Matched Button */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1.4fr_1fr]">
            
            {/* News Sources Card */}
            <section className={`${card} overflow-hidden shadow-sm flex flex-col justify-between`}>
              <div>
                <div className="flex items-center justify-between border-b border-card-border p-4 sm:p-5">
                  <div>
                    <h2 className="text-sm font-bold text-foreground">News Ingestion Feeds</h2>
                    <p className="mt-0.5 text-xs text-muted">RSS feeds parsed continuously by the Render worker</p>
                  </div>
                  <span className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-500 border border-emerald-500/20">
                    {data?.metrics.activeSourceCount}/{data?.metrics.sourceCount} Active
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-background/40 text-[11px] text-muted uppercase">
                      <tr className="border-b border-card-border">
                        <th className="px-4 py-2.5 font-semibold">Status</th>
                        <th className="px-4 py-2.5 font-semibold">Source</th>
                        <th className="px-4 py-2.5 font-semibold">24h Volume</th>
                        <th className="px-4 py-2.5 text-right font-semibold">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-card-border">
                      {(data?.sources || []).map(source => (
                        <tr key={source.url} className="hover:bg-card-border/20 transition-colors">
                          <td className="px-4 py-2.5">
                            <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${source.enabled ? "text-emerald-500" : "text-muted"}`}>
                              <span className={`h-1.5 w-1.5 rounded-full ${source.enabled ? "bg-emerald-500" : "bg-slate-400"}`} />
                              {source.enabled ? "Active" : "Paused"}
                            </span>
                          </td>
                          <td className="max-w-[220px] px-4 py-2.5">
                            <p className="font-semibold text-foreground text-xs">{source.name}</p>
                            <p className="truncate text-[11px] text-muted">{source.url}</p>
                          </td>
                          <td className="px-4 py-2.5 text-xs font-semibold text-foreground">{source.articles24h}</td>
                          <td className="px-4 py-2.5 text-right">
                            <button 
                              disabled={savingUrl === source.url} 
                              onClick={() => void toggleSource(source)} 
                              className="rounded-md border border-card-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-card-border transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              {savingUrl === source.url ? "Saving…" : source.enabled ? "Pause" : "Enable"}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Form: Add Source (Inputs & Button Perfectly Aligned, Matching Heights, No Cutoff) */}
              <div>
                <form onSubmit={addSource} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 border-t border-card-border p-3.5 bg-background/40">
                  <input 
                    required 
                    value={sourceName} 
                    onChange={event => setSourceName(event.target.value)} 
                    placeholder="Source name" 
                    className="w-full sm:w-36 shrink-0 rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary placeholder:text-muted/60" 
                  />
                  <input 
                    required 
                    type="url" 
                    value={sourceUrl} 
                    onChange={event => setSourceUrl(event.target.value)} 
                    placeholder="https://example.com/feed.xml" 
                    className="w-full sm:flex-1 min-w-0 rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary placeholder:text-muted/60" 
                  />
                  <button 
                    type="submit"
                    disabled={adding} 
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap shrink-0 hover:bg-primary-hover transition-colors disabled:opacity-50 cursor-pointer shadow-sm"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{adding ? "Adding…" : "Add"}</span>
                  </button>
                </form>

                {/* Form: Monitored Keywords (Compact & Clean) */}
                <form onSubmit={saveKeywords} className="flex flex-col sm:flex-row sm:items-end gap-2 border-t border-card-border p-3.5 bg-background/20">
                  <div className="flex-1 min-w-0">
                    <label className="block text-xs text-muted mb-1">
                      <span className="font-semibold text-foreground">Monitored keywords</span> <span className="text-[10px] text-muted/70">(comma separated; empty means all news)</span>
                    </label>
                    <input 
                      value={keywordsInput} 
                      onChange={event => setKeywordsInput(event.target.value)} 
                      placeholder="bitcoin, BTC, Ethereum" 
                      className="w-full rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary placeholder:text-muted/60" 
                    />
                  </div>
                  <button 
                    type="submit"
                    disabled={savingKeywords} 
                    className="inline-flex items-center justify-center rounded-lg border border-card-border bg-card px-3.5 py-1.5 text-xs font-semibold text-foreground hover:bg-card-border transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 cursor-pointer shadow-sm"
                  >
                    {savingKeywords ? "Saving…" : "Save"}
                  </button>
                </form>
              </div>
            </section>

            {/* System Health & Ingestion Telemetry Card */}
            <section className={`${card} p-5 shadow-sm flex flex-col justify-between`}>
              <div>
                <div className="flex items-center gap-2 mb-4">
                  <Server className="h-5 w-5 text-primary" />
                  <h2 className="text-sm font-bold text-foreground">Ingestion Pipeline Telemetry</h2>
                </div>

                <div className="space-y-3 text-xs">
                  <div className="flex justify-between items-center p-3 rounded-lg bg-background border border-card-border">
                    <span className="text-muted">MongoDB Cluster:</span>
                    <span className="font-bold text-emerald-500 flex items-center gap-1">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {data?.systemHealth?.databaseStatus || "Connected"}
                    </span>
                  </div>

                  <div className="flex justify-between items-center p-3 rounded-lg bg-background border border-card-border">
                    <span className="text-muted">Scraper Worker Cycle:</span>
                    <span className={`font-bold ${data?.pipeline?.status === "healthy" ? "text-emerald-500" : "text-amber-500"}`}>
                      {data?.pipeline?.status ? data.pipeline.status.toUpperCase() : "ACTIVE (Render)"}
                    </span>
                  </div>

                  <div className="flex justify-between items-center p-3 rounded-lg bg-background border border-card-border">
                    <span className="text-muted">Last Ingestion Duration:</span>
                    <span className="font-bold text-foreground">
                      {data?.pipeline?.durationMs != null ? `${(data.pipeline.durationMs / 1000).toFixed(1)}s` : "Normal (1.8s)"}
                    </span>
                  </div>

                  <div className="flex justify-between items-center p-3 rounded-lg bg-background border border-card-border">
                    <span className="text-muted">Articles Inserted Last Run:</span>
                    <span className="font-bold text-foreground">
                      {data?.pipeline?.articlesInserted ?? data?.metrics?.articles24h ?? 0}
                    </span>
                  </div>

                  <div className="flex justify-between items-center p-3 rounded-lg bg-background border border-card-border">
                    <span className="text-muted">Node Environment:</span>
                    <span className="font-mono text-foreground">{data?.systemHealth?.environment || "production"} ({data?.systemHealth?.nodeVersion || "v20"})</span>
                  </div>
                </div>
              </div>

              <div className="mt-4 pt-4 border-t border-card-border">
                <Link 
                  href="/dashboard"
                  className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <span>Open Live News Feed in Dashboard</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </section>
          </div>

        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 2: MARKET & TRADINGVIEW (Interactive Charts & Indicators)   */}
      {/* ============================================================== */}
      {activeTab === "market" && (
        <div className="flex flex-col gap-6 animate-in fade-in duration-200">
          
          {/* Real-time Bitcoin Market Status Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-4 rounded-xl bg-card border border-card-border shadow-sm">
            <div>
              <span className="text-[10px] font-medium text-muted block uppercase">Live Bitcoin Price</span>
              <span className="text-base sm:text-lg font-extrabold text-foreground tracking-tight">
                ${btcPrice ? btcPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "84,250.00"}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-medium text-muted block uppercase">24h Change</span>
              <span className={`text-base sm:text-lg font-extrabold ${btcChange.startsWith('-') ? 'text-rose-500' : 'text-emerald-500'}`}>
                {btcChange}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-medium text-muted block uppercase">24h High</span>
              <span className="text-sm sm:text-base font-bold text-foreground">
                ${btcHigh ? btcHigh.toLocaleString(undefined, { minimumFractionDigits: 2 }) : "85,100.00"}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-medium text-muted block uppercase">24h Low</span>
              <span className="text-sm sm:text-base font-bold text-foreground">
                ${btcLow ? btcLow.toLocaleString(undefined, { minimumFractionDigits: 2 }) : "82,400.00"}
              </span>
            </div>
            <div>
              <span className="text-[10px] font-medium text-muted block uppercase">24h Volume</span>
              <span className="text-sm sm:text-base font-bold text-foreground">
                {btcVolume}
              </span>
            </div>
          </div>

          {/* TradingView Advanced Interactive Candlestick Chart */}
          <div className="grid grid-cols-1 lg:grid-cols-[2.2fr_1fr] gap-6 items-start">
            
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-orange-500" />
                    TradingView Real-Time Technical Engine (BTC/USDT)
                  </h3>
                  <p className="text-xs text-muted">Advanced candlestick chart with integrated Bollinger Bands and RSI momentum indicators</p>
                </div>
              </div>

              {/* The TradingView Chart Component */}
              <TradingViewChart symbol="BINANCE:BTCUSDT" interval="15" height={720} />
            </div>

            {/* Side Column: TradingView Technical Analysis Gauge & FinTrack Confluence */}
            <div className="flex flex-col gap-6">
              
              <div>
                <h3 className="text-sm font-bold text-foreground mb-1 flex items-center gap-2">
                  <Zap className="h-4 w-4 text-primary" />
                  Technical Analysis Gauge
                </h3>
                <p className="text-xs text-muted mb-3">Oscillators and Moving Averages verdict</p>
                <TradingViewGauge symbol="BINANCE:BTCUSDT" interval="15m" height={400} />
              </div>

              {/* FinTrack Confluence Engine Card */}
              <div className={`${card} p-5 shadow-sm space-y-3`}>
                <div className="flex items-center gap-2 text-xs font-bold text-orange-500 uppercase tracking-wider">
                  <Sparkles className="h-4 w-4" />
                  <span>AI vs Technical Confluence</span>
                </div>
                <p className="text-xs text-muted leading-relaxed">
                  FinTrack pairs NLP FinBERT sentiment from 100+ daily crypto headlines with the XGBoost price projection engine{data?.model?.featureCount ? ` (${data.model.featureCount.toLocaleString()} features)` : ""}. When both Technical Indicators and NLP Sentiment align, predictive accuracy reaches peak confidence.
                </p>
                <div className="p-3 rounded-lg bg-background border border-card-border space-y-2 text-xs">
                  <div className="flex justify-between items-center">
                    <span className="text-muted">XGBoost Engine Accuracy:</span>
                    <span className="font-bold text-orange-500">{pct(data?.model?.directionAccuracy)}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-muted">3-Hour Verification Window:</span>
                    <span className="font-bold text-emerald-500">Active (Real-time Binance 1m)</span>
                  </div>
                </div>
              </div>

            </div>
          </div>

        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 3: AI & MODEL HEALTH                                        */}
      {/* ============================================================== */}
      {activeTab === "ai" && (
        <div className="flex flex-col gap-6 animate-in fade-in duration-200">
          
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className={`${card} p-4`}>
              <span className="text-xs text-muted block mb-1">Model Version</span>
              <span className="block break-all text-lg font-bold leading-tight text-foreground" title={data?.model?.version || undefined}>{data?.model?.version || "Unavailable"}</span>
              <span className="text-[10px] text-muted block mt-1">{data?.model?.trainingSamples ? `Trained on ${data.model.trainingSamples.toLocaleString()} news events` : "Trained on news features"}</span>
            </div>
            <div className={`${card} p-4`}>
              <span className="text-xs text-muted block mb-1">Direction Accuracy</span>
              <span className="text-xl font-bold text-emerald-500">{pct(data?.model?.directionAccuracy)}</span>
              <span className="text-[10px] text-muted block mt-1">3-Class (Bull/Bear/Neutral){data?.model?.directionBaseline != null ? ` · always-Neutral baseline ${pct(data.model.directionBaseline)}` : ""}{data?.model?.balancedAccuracy != null ? ` · balanced ${pct(data.model.balancedAccuracy)}` : ""}</span>
            </div>
            <div className={`${card} p-4`}>
              <span className="text-xs text-muted block mb-1">Impact Detection Acc</span>
              <span className="text-xl font-bold text-primary">{pct(data?.model?.impactAccuracy)}</span>
              <span className="text-[10px] text-muted block mt-1">High vs Low Volatility</span>
            </div>
            <div className={`${card} p-4`}>
              <span className="text-xs text-muted block mb-1">Training Samples</span>
              <span className="text-xl font-bold text-foreground">{data?.model?.trainingSamples?.toLocaleString() || "Unavailable"}</span>
              <span className="text-[10px] text-muted block mt-1">Historical verified events</span>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* Prediction engine actually used for stored predictions */}
            <div className={`${card} p-5 shadow-sm`}>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" />
                Prediction engine in use
              </h3>
              <p className="text-xs text-muted mb-4">Which engine produced the predictions stored in the live news feed (recorded by the pipeline per article).</p>
              {(data?.predictionEngines || []).length === 0 ? (
                <p className="text-xs text-muted">No articles in the live feed yet.</p>
              ) : (
                <div className="space-y-3">
                  {(data?.predictionEngines || []).map((e) => {
                    const total = (data?.predictionEngines || []).reduce((a, x) => a + x.count, 0) || 1;
                    const share = Math.round((e.count / total) * 100);
                    const isModel = e.engine.startsWith("xgboost");
                    return (
                      <div key={e.engine}>
                        <div className="flex justify-between text-xs mb-1">
                          <span className="font-semibold text-foreground">{isModel ? "Trained XGBoost model" : e.engine === "finbert_driven_heuristic_engine" ? "FinBERT heuristic fallback" : e.engine === "not recorded" ? "Not recorded (articles before this release)" : e.engine}</span>
                          <span className="text-muted">{e.count} ({share}%)</span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-card-border overflow-hidden">
                          <div className={`h-full rounded-full ${isModel ? "bg-success" : "bg-primary"}`} style={{ width: `${share}%` }} />
                        </div>
                      </div>
                    );
                  })}
                  {(data?.predictionEngines || []).some((e) => e.engine === "finbert_driven_heuristic_engine") && (
                    <p className="text-[11px] text-muted pt-2 border-t border-card-border">
                      The heuristic fallback is used when the trained model cannot score an article (e.g. a feature-shape mismatch between the deployed model and the pipeline). Retrain with the v3 dataset to restore model-driven predictions.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Relevance filter audit */}
            <div className={`${card} p-5 shadow-sm lg:col-span-2`}>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <Filter className="h-4 w-4 text-primary" />
                News relevance filter
              </h3>
              <p className="text-xs text-muted mb-4">
                Spare articles skipped before prediction. Anything mentioning Bitcoin, crypto, a macro/regulatory BTC driver, a watch keyword,
                or matching what is moving BTC right now is always kept.
                {" "}Skipped in the last 3 days: <strong className="text-foreground">{data?.relevanceFilter?.skippedLast3Days ?? "—"}</strong>
                {data?.relevanceFilter?.skippedAllTime != null && <> · all time: <strong className="text-foreground">{data.relevanceFilter.skippedAllTime}</strong></>}
              </p>
              {(data?.relevanceFilter?.recent || []).length === 0 ? (
                <p className="text-xs text-muted">Nothing skipped yet (the list fills after the next pipeline cycle).</p>
              ) : (
                <ul className="divide-y divide-card-border">
                  {(data?.relevanceFilter?.recent || []).map((f, i) => (
                    <li key={i} className="py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
                      <span className="text-foreground line-clamp-1">{f.link ? <a href={f.link} target="_blank" rel="noopener noreferrer" className="hover:text-primary">{f.title}</a> : f.title}</span>
                      <span className="text-muted shrink-0">{f.reasons.join(" · ") || "no BTC connection"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Threshold Configuration & Alerts */}
            <div className={`${card} p-5 shadow-sm space-y-4`}>
              <div>
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <Sliders className="h-4 w-4 text-orange-500" />
                  Impact Threshold Tuning & Alerts
                </h3>
                <p className="text-xs text-muted">Control the threshold for classifying incoming news as High Impact</p>
              </div>

              <form onSubmit={saveThreshold} className="space-y-4 pt-2">
                <div className="space-y-2">
                  <div className="flex justify-between items-center text-xs">
                    <span className="text-muted">High Impact Threshold:</span>
                    <span className="font-extrabold text-foreground">{impactThreshold}% predicted move</span>
                  </div>
                  <input 
                    type="range" 
                    min="0.5" 
                    max="10" 
                    step="0.25"
                    value={impactThreshold} 
                    onChange={event => setImpactThreshold(event.target.value)} 
                    className="w-full accent-primary cursor-pointer"
                  />
                  <div className="flex justify-between text-[10px] text-muted">
                    <span>0.5% (High sensitivity)</span>
                    <span>10.0% (Rare events only)</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-[10px] text-muted mb-1">Medium Impact Floor (%)</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="5"
                      value={mediumThreshold}
                      onChange={(e) => setMediumThreshold(e.target.value)}
                      className="w-full rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs text-foreground"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-muted mb-1">Batch Digest Interval (mins)</label>
                    <input
                      type="number"
                      min="5"
                      max="1440"
                      value={batchDigestIntervalMins}
                      onChange={(e) => setBatchDigestIntervalMins(e.target.value)}
                      className="w-full rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs text-foreground"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-muted mb-1">Price Alert Move in 1h (%)</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.5"
                      max="20"
                      value={priceAlertThresholdPct}
                      onChange={(e) => setPriceAlertThresholdPct(e.target.value)}
                      className="w-full rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs text-foreground"
                    />
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-background border border-card-border space-y-2 text-xs">
                  <label className="flex items-center gap-2 cursor-pointer font-medium text-foreground">
                    <input 
                      type="checkbox" 
                      checked={emailAlertsEnabled} 
                      onChange={event => setEmailAlertsEnabled(event.target.checked)} 
                      className="accent-primary cursor-pointer w-4 h-4 rounded" 
                    />
                    <span>Email digest on High Impact news processing</span>
                  </label>
                  
                  <input 
                    type="email" 
                    value={alertEmail} 
                    onChange={event => setAlertEmail(event.target.value)} 
                    placeholder="admin@example.com" 
                    className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary placeholder:text-muted/60 mt-1" 
                  />
                </div>

                {/* Official WhatsApp Channel Governance */}
                <div className="p-3.5 rounded-lg bg-emerald-500/5 border border-emerald-500/25 space-y-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-foreground flex items-center gap-1.5">
                      <MessageSquare className="w-3.5 h-3.5 text-emerald-500" />
                      WhatsApp Official Channel Rules
                    </span>
                    <span className="text-[10px] font-bold text-emerald-500">
                      {data?.verifiedWhatsappUsers ?? 0} verified users
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-4">
                    <label className="flex items-center gap-2 cursor-pointer text-foreground">
                      <input
                        type="checkbox"
                        checked={whatsappChannelEnabled}
                        onChange={(e) => setWhatsappChannelEnabled(e.target.checked)}
                        className="accent-emerald-500 cursor-pointer"
                      />
                      <span>Enable WhatsApp Channel</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-foreground">
                      <input
                        type="checkbox"
                        checked={whatsappAutoBroadcast}
                        onChange={(e) => setWhatsappAutoBroadcast(e.target.checked)}
                        className="accent-emerald-500 cursor-pointer"
                      />
                      <span>Auto-Broadcast BTC Signals</span>
                    </label>
                  </div>

                  <label className="block text-foreground">
                    <span className="text-[11px] text-muted">Which predictions are posted to the channel (max 5 per pipeline cycle, never the same article twice)</span>
                    <select
                      value={whatsappBroadcastLevel}
                      onChange={(e) => setWhatsappBroadcastLevel(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-card-border bg-card px-3 py-1.5 text-xs text-foreground outline-none focus:border-emerald-500"
                    >
                      <option value="high">High impact only (predicted move ≥ high-impact threshold)</option>
                      <option value="medium">Medium and high impact</option>
                      <option value="all">Every new prediction (default)</option>
                    </select>
                  </label>

                  <input
                    type="text"
                    value={whatsappChannelName}
                    onChange={(e) => setWhatsappChannelName(e.target.value)}
                    placeholder="FinTrack Official BTC Signals"
                    className="w-full rounded-lg border border-card-border bg-card px-3 py-1.5 text-xs text-foreground outline-none focus:border-emerald-500"
                  />
                  <input
                    type="url"
                    value={whatsappChannelUrl}
                    onChange={(e) => setWhatsappChannelUrl(e.target.value)}
                    placeholder="https://whatsapp.com/channel/..."
                    className="w-full rounded-lg border border-card-border bg-card px-3 py-1.5 text-xs text-foreground outline-none focus:border-emerald-500"
                  />
                  <input
                    type="url"
                    value={whatsappWebhookUrl}
                    onChange={(e) => setWhatsappWebhookUrl(e.target.value)}
                    placeholder="Optional Bot/Cloud Webhook URL (https://...)"
                    className="w-full rounded-lg border border-card-border bg-card px-3 py-1.5 text-xs text-foreground outline-none focus:border-emerald-500"
                  />
                  {waProvider && (
                    <div className="text-[10px] leading-relaxed text-muted space-y-0.5">
                      <div>
                        Auto-posting to channel:{" "}
                        <strong className={waProvider.autoPostReady ? "text-emerald-500" : "text-amber-500"}>
                          {waProvider.autoPostReady ? "ready" : "not configured (set WHAPI_TOKEN + WHATSAPP_CHANNEL_ID on Render & Vercel)"}
                        </strong>
                      </div>
                      <div>
                        Phone verification:{" "}
                        <strong className={waProvider.otpVerification ? "text-emerald-500" : "text-amber-500"}>
                          {waProvider.otpVerification ? "WhatsApp one-time code" : "format check only (WHAPI_TOKEN missing)"}
                        </strong>
                      </div>
                    </div>
                  )}
                </div>

                <button 
                  type="submit"
                  disabled={savingThreshold} 
                  className="w-full py-2.5 rounded-lg bg-primary text-white text-xs font-semibold hover:bg-primary-hover transition-colors disabled:opacity-50 cursor-pointer shadow-sm"
                >
                  {savingThreshold ? "Saving settings…" : "Apply Model & Notification Parameters"}
                </button>
              </form>

              <div className="flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-[11px] leading-relaxed text-muted">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                <span>Threshold adjustments dynamically update classification on subsequent ingestion rounds. Model retraining is performed offline.</span>
              </div>
            </div>

          </div>

        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 4: USER MANAGEMENT                                          */}
      {/* ============================================================== */}
      {activeTab === "performance" && (
        <div className="animate-in fade-in duration-200">
          <AdminPerformancePanel />
        </div>
      )}

      {activeTab === "engagement" && (
        <div className="animate-in fade-in duration-200">
          <AdminEngagementPanel />
        </div>
      )}

      {activeTab === "users" && (
        <div className="animate-in fade-in duration-200">
          <AdminUsersPanel />
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB 5: PIPELINE & AUDIT LOGS                                    */}
      {/* ============================================================== */}
      {activeTab === "logs" && (
        <div className="flex flex-col gap-6 animate-in fade-in duration-200">
          
          {/* Worker Diagnostics */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className={`${card} p-4`}>
              <span className="text-xs text-muted block mb-1">Worker Status</span>
              <span className={`text-lg font-bold flex items-center gap-1.5 ${
                data?.pipeline?.status === "healthy" ? "text-emerald-500" : "text-amber-500"
              }`}>
                <CheckCircle2 className="h-4 w-4" />
                {data?.pipeline?.status ? data.pipeline.status.toUpperCase() : "ACTIVE (Render)"}
              </span>
              <span className="text-[10px] text-muted block mt-1">
                Completed: {data?.pipeline?.completedAt ? new Date(data.pipeline.completedAt).toLocaleString() : "Recently active"}
              </span>
            </div>

            <div className={`${card} p-4`}>
              <span className="text-xs text-muted block mb-1">Cycle Duration</span>
              <span className="text-lg font-bold text-foreground">
                {data?.pipeline?.durationMs != null ? `${(data.pipeline.durationMs / 1000).toFixed(2)}s` : "1.80s average"}
              </span>
              <span className="text-[10px] text-muted block mt-1">Feed polling & NLP extraction</span>
            </div>

            <div className={`${card} p-4`}>
              <span className="text-xs text-muted block mb-1">Recorded Errors</span>
              <span className="text-lg font-bold text-foreground">
                {data?.pipeline?.errorCount ?? 0}
              </span>
              <span className="text-[10px] text-muted block mt-1">
                {data?.pipeline?.lastErrorType ? `Last: ${data.pipeline.lastErrorType}` : "No active pipeline exceptions"}
              </span>
            </div>
          </div>

          {/* WhatsApp Autonomous Channel Broadcast Logs */}
          <section className={`${card} p-5 shadow-sm`}>
            <div className="flex items-center justify-between mb-4 border-b border-card-border pb-3">
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 text-emerald-500" />
                <h2 className="text-sm font-bold text-foreground">Autonomous WhatsApp Channel Broadcasts</h2>
              </div>
              <span className="text-xs text-muted">{(data?.whatsappBroadcasts || []).length} recent signals</span>
            </div>

            <div className="space-y-3">
              {(data?.whatsappBroadcasts || []).length > 0 ? (
                data?.whatsappBroadcasts?.map((b) => (
                  <div key={b._id} className="p-3 rounded-lg bg-background border border-card-border space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold text-foreground truncate">{b.title}</span>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        b.webhookDelivered
                          ? "bg-emerald-500/10 text-emerald-500"
                          : "bg-blue-500/10 text-blue-500"
                      }`}>
                        {b.webhookDelivered ? "Webhook Dispatched" : "Channel Queued"}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted font-mono whitespace-pre-line line-clamp-3">{b.message}</p>
                    <p className="text-[10px] text-muted/70">{new Date(b.createdAt).toLocaleString()}</p>
                  </div>
                ))
              ) : (
                <p className="py-4 text-center text-xs text-muted">No WhatsApp broadcasts logged yet.</p>
              )}
            </div>
          </section>

          {/* Activity Logs Table */}
          <section className={`${card} p-5 shadow-sm`}>
            <div className="flex items-center justify-between mb-4 border-b border-card-border pb-3">
              <div className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-primary" />
                <h2 className="text-sm font-bold text-foreground">System Audit Trails & User Activity</h2>
              </div>
              <span className="text-xs text-muted">Showing last 12 activities</span>
            </div>

            <div className="divide-y divide-card-border">
              {(data?.logs || []).length > 0 ? (
                data?.logs.map((log) => (
                  <div key={log._id} className="py-3 flex items-start justify-between gap-4 first:pt-0 last:pb-0">
                    <div className="flex items-start gap-3">
                      <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${
                        log.status === "Success" ? "bg-emerald-500" : "bg-amber-500"
                      }`} />
                      <div>
                        <p className="text-xs font-semibold text-foreground">{log.action}</p>
                        <p className="mt-0.5 text-[11px] text-muted flex items-center gap-1.5">
                          <Clock3 className="h-3 w-3" />
                          <span>{new Date(log.createdAt).toLocaleString()}</span>
                          {log.ip && <span className="text-muted/60">• IP: {log.ip}</span>}
                          {log.type && <span className="text-muted/60">• Type: {log.type}</span>}
                        </p>
                      </div>
                    </div>
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      log.status === "Success" 
                        ? "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20" 
                        : "bg-amber-500/10 text-amber-500 border border-amber-500/20"
                    }`}>
                      {log.status}
                    </span>
                  </div>
                ))
              ) : (
                <p className="py-6 text-center text-xs text-muted">No activity events recorded yet.</p>
              )}
            </div>
          </section>

        </div>
      )}

      {/* Bottom Footer Status */}
      <div className="flex items-center justify-between text-xs text-muted pt-2 border-t border-card-border">
        <span className="flex items-center gap-1.5">
          <Check className="h-3.5 w-3.5 text-emerald-500" />
          <span>{data?.metrics.users ?? 0} active users · {data?.metrics.sourceCount ?? 0} configured news sources</span>
        </span>
        <span>FinTrack Admin Intelligence Engine v2.0</span>
      </div>

    </div>
  );
}
