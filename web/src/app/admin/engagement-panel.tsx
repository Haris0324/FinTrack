"use client";
import { confirmDialog } from "@/components/ui/ConfirmDialog";

import { FormEvent, useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CheckCircle2, Loader2, Megaphone, RefreshCw, Send, XCircle } from "lucide-react";
import { useTheme } from "@/components/providers/ThemeProvider";
import AppLoader from "@/components/ui/AppLoader";

const card = "rounded-xl border border-card-border bg-card";

type Engagement = {
  days: number;
  notifications: {
    byChannel: Record<string, number>;
    byDeliveryMode: Record<string, number>;
    total: number;
    readRatePct: number | null;
    dismissRatePct: number | null;
    daily: Array<{ date: string; count: number; high: number }>;
    whatsappPosts: { delivered: number; failed: number };
    providers: { webPush: boolean; whatsappOtp: boolean; whatsappChannel: boolean; email: boolean };
  };
  users: { total: number; activeLast7d: number; withPush: number; phoneVerified: number; whatsappFollowers: number; withWatchlist: number };
  features: {
    exchangeConnections: Record<string, number>;
    exchangeOrders: Array<{ environment: string; status: string; count: number; notionalUsd: number }>;
    paperAccounts: number;
    paperTrades: { manual: number; followingSignal: number; signalRealizedPnlUsd: number };
    priceTargets: Record<string, number>;
    savedArticles: number;
    announcements: number;
  };
};
type Announcement = { _id: string; title: string; body: string; severity: string; channels: string[]; createdBy: string; createdAt: string; stats?: { recipients: number; push: number; email: number; whatsapp: boolean } };

const CHANNEL_LABELS: Record<string, string> = { in_app: "In-app", web_push: "Web Push", email: "E-mail", whatsapp: "WhatsApp", telegram: "Telegram" };
const pctOf = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");

/** Admin → Engagement & Announcements. */
export default function AdminEngagementPanel() {
  const { isDark } = useTheme();
  const [data, setData] = useState<Engagement | null>(null);
  const [items, setItems] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [severity, setSeverity] = useState<"info" | "warning" | "critical">("info");
  const [channels, setChannels] = useState<string[]>(["push"]);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [a, b] = await Promise.all([fetch("/api/admin/analytics?days=30", { cache: "no-store" }), fetch("/api/admin/announcements", { cache: "no-store" })]);
      const [da, db] = await Promise.all([a.json(), b.json()]);
      if (!a.ok) throw new Error(da.error || "Could not load engagement");
      setData(da);
      setItems(db.items || []);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load engagement");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (severity === "critical" && !(await confirmDialog({ title: "Send a critical announcement?", message: "Critical announcements reach every active user, even those who turned off System Updates.", confirmLabel: "Send to everyone", tone: "danger" }))) return;
    setSending(true);
    try {
      const r = await fetch("/api/admin/announcements", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, body, severity, channels }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not send");
      toast.success(d.message);
      setTitle("");
      setBody("");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not send");
    } finally {
      setSending(false);
    }
  };

  const axis = isDark ? "#94a3b8" : "#64748b";
  const grid = isDark ? "rgba(148,163,184,0.12)" : "rgba(100,116,139,0.15)";
  const n = data?.notifications;
  const u = data?.users;
  const f = data?.features;
  const providerRows = n
    ? ([
        ["Web Push (VAPID)", n.providers.webPush],
        ["WhatsApp OTP provider", n.providers.whatsappOtp],
        ["WhatsApp channel", n.providers.whatsappChannel],
        ["E-mail (SMTP)", n.providers.email],
      ] as const)
    : [];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-bold text-foreground">Engagement & announcements</h2>
          <p className="text-xs text-muted">Notification delivery, feature adoption and admin broadcasts (last 30 days).</p>
        </div>
        <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-lg border border-card-border px-2.5 py-1.5 text-xs text-muted hover:text-foreground">
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {error && <p className="rounded-lg border border-danger/30 bg-danger/5 p-3 text-xs text-danger">{error}</p>}

      <form onSubmit={send} className={`${card} space-y-3 p-4`}>
        <h3 className="flex items-center gap-2 text-sm font-bold text-foreground"><Megaphone className="h-4 w-4 text-primary" /> Broadcast an announcement</h3>
        <p className="text-[11px] text-muted">Delivered to every active user&apos;s alert bell. Push and e-mail respect each user&apos;s channel settings; info/warning respect their &quot;System Updates&quot; toggle.</p>
        <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required minLength={3} placeholder="Title, e.g. Scheduled maintenance tonight" className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} required minLength={3} rows={3} placeholder="Message" className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <label className="flex items-center gap-2 text-muted">
            Severity
            <select value={severity} onChange={(e) => setSeverity(e.target.value as typeof severity)} className="rounded-md border border-card-border bg-background px-2 py-1 text-foreground">
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
            </select>
          </label>
          {[
            ["push", "Web Push"],
            ["email", "E-mail"],
            ["whatsapp", "WhatsApp channel"],
          ].map(([id, label]) => (
            <label key={id} className="flex items-center gap-1.5 text-foreground">
              <input type="checkbox" checked={channels.includes(id)} onChange={(e) => setChannels((c) => (e.target.checked ? [...c, id] : c.filter((x) => x !== id)))} className="accent-[var(--primary)]" />
              {label}
            </label>
          ))}
          <span className="text-muted">{body.length}/1000</span>
          <button type="submit" disabled={sending} className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 font-bold text-white hover:bg-primary-hover disabled:opacity-50">
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send
          </button>
        </div>
      </form>

      {loading && !data ? (
        <AppLoader label="Loading…" />
      ) : n && u && f ? (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
            {[
              ["Users", u.total, `${u.activeLast7d} active (7d)`],
              ["Push devices", u.withPush, pctOf(u.withPush, u.total) + " of users"],
              ["Phone verified", u.phoneVerified, pctOf(u.phoneVerified, u.total) + " of users"],
              ["WhatsApp followers", u.whatsappFollowers, `${n.whatsappPosts.delivered} posts sent`],
              ["Alerts sent", n.total, `read rate ${n.readRatePct ?? "—"}%`],
              ["Watchlists", u.withWatchlist, `${f.priceTargets.active ?? 0} active price targets`],
            ].map(([label, value, sub]) => (
              <div key={label as string} className={`${card} p-3`}>
                <p className="text-[10px] font-bold uppercase tracking-wide text-muted">{label}</p>
                <p className="mt-1 text-lg font-bold text-foreground">{Number(value).toLocaleString()}</p>
                <p className="text-[10px] text-muted">{sub}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
            <div className={`${card} p-4`}>
              <h3 className="mb-2 text-sm font-bold text-foreground">Alerts created per day (7 days)</h3>
              <div className="h-52">
                {n.daily.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={n.daily} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                      <CartesianGrid stroke={grid} vertical={false} />
                      <XAxis dataKey="date" tick={{ fontSize: 10, fill: axis }} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: axis }} />
                      <Tooltip contentStyle={{ background: isDark ? "#0f172a" : "#fff", border: `1px solid ${grid}`, borderRadius: 8, fontSize: 12 }} formatter={(v, _n, item: any) => [`${v} (${item.payload.high} high impact)`, "Alerts"]} />
                      <Bar dataKey="count" fill="var(--primary)" radius={[4, 4, 0, 0]} maxBarSize={36} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="pt-16 text-center text-xs text-muted">No alerts in the last 7 days.</p>
                )}
              </div>
            </div>
            <div className={`${card} space-y-3 p-4 text-xs`}>
              <h3 className="text-sm font-bold text-foreground">Delivery channels</h3>
              {Object.keys(n.byChannel).length ? (
                Object.entries(n.byChannel)
                  .sort((a, b) => b[1] - a[1])
                  .map(([ch, count]) => (
                    <div key={ch} className="flex items-center justify-between">
                      <span className="text-foreground">{CHANNEL_LABELS[ch] || ch}</span>
                      <span className="font-semibold text-foreground">{count.toLocaleString()}</span>
                    </div>
                  ))
              ) : (
                <p className="text-muted">No deliveries yet.</p>
              )}
              <p className="border-t border-card-border pt-2 text-muted">
                Modes: {Object.entries(n.byDeliveryMode).map(([m, c]) => `${m} ${c}`).join(" · ") || "—"}
              </p>
              <h3 className="pt-2 text-sm font-bold text-foreground">Provider status</h3>
              {providerRows.map(([label, ok]) => (
                <div key={label} className="flex items-center justify-between">
                  <span className="text-foreground">{label}</span>
                  <span className={`inline-flex items-center gap-1 font-semibold ${ok ? "text-success" : "text-muted"}`}>
                    {ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                    {ok ? "Configured" : "Not configured"}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-4">
            <div className={`${card} p-3 text-xs`}>
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted">Exchange connections</p>
              <p className="mt-1 text-foreground">{Object.entries(f.exchangeConnections).map(([env, c]) => `${env}: ${c}`).join(" · ") || "None"}</p>
              <p className="mt-1 text-muted">{f.exchangeOrders.reduce((a, o) => a + o.count, 0)} orders (30d)</p>
            </div>
            <div className={`${card} p-3 text-xs`}>
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted">Paper trading</p>
              <p className="mt-1 text-foreground">{f.paperAccounts} accounts · {f.paperTrades.manual + f.paperTrades.followingSignal} trades</p>
              <p className="mt-1 text-muted">{f.paperTrades.followingSignal} followed signals (${f.paperTrades.signalRealizedPnlUsd} realized)</p>
            </div>
            <div className={`${card} p-3 text-xs`}>
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted">Price targets</p>
              <p className="mt-1 text-foreground">{Object.entries(f.priceTargets).map(([s, c]) => `${s}: ${c}`).join(" · ") || "None"}</p>
            </div>
            <div className={`${card} p-3 text-xs`}>
              <p className="text-[10px] font-bold uppercase tracking-wide text-muted">Saved articles</p>
              <p className="mt-1 text-foreground">{f.savedArticles.toLocaleString()}</p>
              <p className="mt-1 text-muted">{f.announcements} announcements (30d)</p>
            </div>
          </div>
        </>
      ) : null}

      <div className={`${card} p-4`}>
        <h3 className="mb-3 text-sm font-bold text-foreground">Announcement history</h3>
        {items.length === 0 ? (
          <p className="text-xs text-muted">No announcements sent yet.</p>
        ) : (
          <div className="space-y-2">
            {items.map((a) => (
              <div key={a._id} className="rounded-lg border border-card-border bg-background/50 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    <span className={`mr-2 rounded px-1.5 py-0.5 text-[10px] uppercase ${a.severity === "critical" ? "bg-danger/15 text-danger" : a.severity === "warning" ? "bg-primary/15 text-primary" : "bg-card-border text-muted"}`}>{a.severity}</span>
                    {a.title}
                  </span>
                  <span className="text-muted">{new Date(a.createdAt).toLocaleString()} · {a.createdBy}</span>
                </div>
                <p className="mt-1 whitespace-pre-line text-muted">{a.body}</p>
                {a.stats && (
                  <p className="mt-1 text-[11px] text-muted">
                    {a.stats.recipients} in-app · {a.stats.push} push · {a.stats.email} e-mail{a.channels.includes("whatsapp") ? ` · WhatsApp ${a.stats.whatsapp ? "posted" : "not posted"}` : ""}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
