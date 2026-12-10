"use client";

import { useCallback, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download, Loader2, RefreshCw } from "lucide-react";
import { useTheme } from "@/components/providers/ThemeProvider";
import AppLoader from "@/components/ui/AppLoader";

const card = "rounded-xl border border-card-border bg-card";
const DIRS = ["BULLISH", "NEUTRAL", "BEARISH"] as const;
const fmt = (v: number | null | undefined, suffix = "%") => (v === null || v === undefined ? "—" : `${v}${suffix}`);

type Analytics = {
  days: number;
  performance: {
    verified: number;
    scored: number;
    accuracy: number | null;
    baselineAccuracy: number | null;
    balancedAccuracy: number | null;
    actualDistribution: Record<string, number>;
    confusion: Array<Record<string, number | string>>;
    confidenceBuckets: Array<{ range: string; count: number; accuracy: number | null }>;
    byDay: Array<{ date: string; total: number; accuracy: number | null }>;
    bySource: Array<{ name: string; total: number; accuracy: number | null }>;
    byImpact: Array<{ name: string; total: number; accuracy: number | null }>;
    directionalHitRate: number | null;
    directionalSignals: number;
    avgSignalReturn3hPct: number | null;
    ruleText?: string;
    firstPublishedAt?: string | null;
    lastPublishedAt?: string | null;
    directionalRule?: { hits: number; misses: number; flat: number; calls: number; thresholdPct: number | null; hitRateDecided: number | null; hitRateAllCalls: number | null; oppositeCallHitRate?: number | null };
  };
};

/** Admin → Live Model Performance: verified 3h outcomes, not offline test scores. */
export default function AdminPerformancePanel() {
  const { isDark } = useTheme();
  const [days, setDays] = useState(30);
  const [data, setData] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/admin/analytics?days=${days}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Could not load analytics");
      setData(d);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load analytics");
    } finally {
      setLoading(false);
    }
  }, [days]);

  useEffect(() => {
    void load();
  }, [load]);

  const axis = isDark ? "#94a3b8" : "#64748b";
  const grid = isDark ? "rgba(148,163,184,0.12)" : "rgba(100,116,139,0.15)";
  const tip = { background: isDark ? "#0f172a" : "#fff", border: `1px solid ${grid}`, borderRadius: 8, fontSize: 12 };
  const p = data?.performance;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-foreground">Live model performance</h2>
          <p className="text-xs text-muted">Predictions verified by the pipeline against the real BTC price 3 hours after publication.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-card-border p-0.5 text-xs font-semibold">
            {[7, 30, 90, 365].map((d) => (
              <button key={d} type="button" onClick={() => setDays(d)} className={`rounded-md px-2.5 py-1 ${days === d ? "bg-primary text-white" : "text-muted hover:text-foreground"}`}>
                {d}d
              </button>
            ))}
          </div>
          <button type="button" onClick={() => void load()} className="inline-flex items-center gap-1 rounded-lg border border-card-border px-2.5 py-1.5 text-xs text-muted hover:text-foreground">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      <div className={`${card} flex flex-wrap items-center gap-2 p-3 text-xs`}>
        <span className="font-semibold text-foreground">Export CSV for your report:</span>
        {[
          ["outcomes", "Verified predictions"],
          ["news", "News + predictions"],
          ["alerts", "Alerts sent"],
          ["users", "Users (no secrets)"],
        ].map(([t, label]) => (
          <a key={t} href={`/api/admin/export?type=${t}&days=${days}`} className="inline-flex items-center gap-1 rounded-md border border-card-border px-2.5 py-1 text-muted hover:border-primary hover:text-primary">
            <Download className="h-3.5 w-3.5" /> {label}
          </a>
        ))}
      </div>

      {loading && !data ? (
        <AppLoader label="Loading…" />
      ) : error ? (
        <p className="rounded-lg border border-danger/30 bg-danger/5 p-3 text-xs text-danger">{error}</p>
      ) : p ? (
        <>
          {p.ruleText && (
            <p className={`${card} p-3 text-xs text-muted`}>
              <strong className="text-foreground">Scoring.</strong> {p.ruleText} Period: predictions published in the last {data?.days} days
              {p.firstPublishedAt ? ` (records available ${new Date(p.firstPublishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${new Date(p.lastPublishedAt || p.firstPublishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })})` : ""}.
            </p>
          )}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {[
              ["Directional-rule hit rate", fmt(p.directionalRule?.hitRateDecided), `${p.directionalRule?.hits ?? 0} hit · ${p.directionalRule?.misses ?? 0} miss · ${p.directionalRule?.flat ?? 0} flat (${p.directionalRule?.thresholdPct ?? 0.01}%)`],
              ["Opposite call would score", fmt(p.directionalRule?.oppositeCallHitRate), "baseline for the directional rule"],
              ["Verified predictions", p.scored.toLocaleString(), `${p.verified.toLocaleString()} outcomes stored`],
              ["Strict 3h accuracy", fmt(p.accuracy), "3-class direction at the 3h mark"],
              ["Majority baseline", fmt(p.baselineAccuracy), "always predict the commonest class"],
              ["Balanced accuracy", fmt(p.balancedAccuracy), "mean per-class recall"],
              ["Strict 3h Bull/Bear hit rate", fmt(p.directionalHitRate), `${p.directionalSignals} bullish/bearish calls · avg ${p.avgSignalReturn3hPct ?? "—"}% 3h`],
            ].map(([label, value, sub]) => (
              <div key={label} className={`${card} fade-up p-4 transition-transform hover:-translate-y-0.5`}>
                <p className="text-[10px] font-bold uppercase tracking-wide text-muted">{label}</p>
                <p className="mt-1 text-xl font-bold text-foreground">{value}</p>
                <p className="mt-1 text-[10px] text-muted">{sub}</p>
              </div>
            ))}
          </div>

          {p.accuracy !== null && p.baselineAccuracy !== null && (
            <p className={`${card} p-3 text-xs ${p.accuracy > p.baselineAccuracy ? "text-success" : "text-muted"}`}>
              {p.accuracy > p.baselineAccuracy
                ? `The model beats the majority-class baseline by ${(p.accuracy - p.baselineAccuracy).toFixed(1)} points in this window.`
                : `The model does not beat the majority-class baseline in this window (${p.accuracy}% vs ${p.baselineAccuracy}%). Balanced accuracy is the fairer metric when one direction dominates.`}
            </p>
          )}

          <div className="grid gap-6 lg:grid-cols-2">
            <div className={`${card} p-4`}>
              <h3 className="mb-2 text-sm font-bold text-foreground">Daily live accuracy</h3>
              <div className="h-56">
                {p.byDay.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={p.byDay} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                      <CartesianGrid stroke={grid} vertical={false} />
                      <XAxis dataKey="date" tick={{ fontSize: 10, fill: axis }} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: axis }} unit="%" />
                      <Tooltip contentStyle={tip} formatter={(v, _n, item: any) => [`${v}% of ${item.payload.total}`, "Accuracy"]} />
                      <Line type="monotone" dataKey="accuracy" stroke="var(--primary)" strokeWidth={2} dot={{ r: 4 }} connectNulls />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="pt-20 text-center text-xs text-muted">No verified predictions in this window.</p>
                )}
              </div>
            </div>
            <div className={`${card} p-4`}>
              <h3 className="mb-2 text-sm font-bold text-foreground">Calibration: accuracy by confidence</h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={p.confidenceBuckets} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                    <CartesianGrid stroke={grid} vertical={false} />
                    <XAxis dataKey="range" tick={{ fontSize: 10, fill: axis }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 10, fill: axis }} unit="%" />
                    <Tooltip contentStyle={tip} formatter={(v, _n, item: any) => [v === null ? "no data" : `${v}% (n=${item.payload.count})`, "Accuracy"]} />
                    <Bar dataKey="accuracy" fill="var(--primary)" radius={[4, 4, 0, 0]} maxBarSize={44} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <div className={`${card} p-4`}>
              <h3 className="mb-2 text-sm font-bold text-foreground">Confusion matrix</h3>
              <table className="w-full text-center text-xs">
                <thead className="text-muted"><tr><th className="py-1 text-left">Pred ↓ / Act →</th>{DIRS.map((d) => <th key={d}>{d.slice(0, 4)}</th>)}</tr></thead>
                <tbody>
                  {p.confusion.map((row) => (
                    <tr key={String(row.predicted)} className="border-t border-card-border">
                      <td className="py-1.5 text-left font-semibold text-foreground">{String(row.predicted)}</td>
                      {DIRS.map((d) => <td key={d} className={row.predicted === d ? "font-bold text-success" : "text-foreground"}>{row[d]}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-[10px] text-muted">
                Actual distribution: {DIRS.map((d) => `${d} ${p.actualDistribution[d] ?? 0}`).join(" · ")}
              </p>
            </div>
            {[
              ["By source", p.bySource],
              ["By predicted impact", p.byImpact],
            ].map(([title, rows]) => (
              <div key={title as string} className={`${card} p-4`}>
                <h3 className="mb-2 text-sm font-bold text-foreground">{title as string}</h3>
                {(rows as Analytics["performance"]["bySource"]).length ? (
                  <table className="w-full text-xs">
                    <tbody>
                      {(rows as Analytics["performance"]["bySource"]).map((r) => (
                        <tr key={r.name} className="border-t border-card-border first:border-0">
                          <td className="py-1.5 text-foreground">{r.name}</td>
                          <td className="text-right text-muted">{r.total}</td>
                          <td className="w-16 text-right font-semibold text-foreground">{fmt(r.accuracy)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="text-xs text-muted">No data.</p>
                )}
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
