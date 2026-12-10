"use client";

import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CheckCircle2, Info, Loader2, Target, XCircle } from "lucide-react";
import { useTheme } from "@/components/providers/ThemeProvider";
import AppLoader from "@/components/ui/AppLoader";

type Summary = {
  days: number;
  verified: number;
  scored: number;
  accuracy: number | null;
  baselineAccuracy: number | null;
  balancedAccuracy: number | null;
  confusion: Array<{ predicted: string; BULLISH: number; NEUTRAL: number; BEARISH: number }>;
  confidenceBuckets: Array<{ range: string; count: number; accuracy: number | null }>;
  byDay: Array<{ date: string; total: number; accuracy: number | null }>;
  bySource: Array<{ name: string; total: number; accuracy: number | null }>;
  directionalSignals: number;
  directionalHitRate: number | null;
  avgSignalReturn3hPct: number | null;
  recent: Array<{ title: string; source: string; predicted: string | null; actual: string; return3hPct: number; correct: boolean | null; confidence: number | null; verifiedAt: string | null; publishedAt: string | null; directionalOutcome: "HIT" | "MISS" | "FLAT" | null; directionalMinutes: number | null; bestMovePct?: number | null; bestMoveMinutes?: number | null }>;
  directionalRule: { rated: number; thresholdPct: number | null; calls: number; hits: number; misses: number; flat: number; hitRateDecided: number | null; hitRateAllCalls: number | null; neutralCalls: number; neutralHitRate: number | null; overallHitRate: number | null; oppositeCallHitRate?: number | null };
  ruleText: string;
  minConfidence: number;
  coverage: { minConfidence: number; kept: number; total: number; coveragePct: number | null };
  firstPublishedAt: string | null;
  lastPublishedAt: string | null;
  offlineModel: { version: string | null; directionAccuracy: number | null; directionBaseline?: number | null; balancedAccuracy?: number | null; impactAccuracy: number | null; trainSamples: number | null } | null;
};

const DIRS = ["BULLISH", "NEUTRAL", "BEARISH"] as const;
const fmtPct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v}%`);

export default function TrackRecordPage() {
  const { isDark } = useTheme();
  const [days, setDays] = useState(30);
  const [minConf, setMinConf] = useState(0);
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/track-record?days=${days}&minConfidence=${minConf}`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json();
        if (cancelled) return;
        if (!r.ok) setError(d.error || "Could not load track record");
        else {
          setData(d);
          setError(null);
        }
      })
      .catch(() => !cancelled && setError("Could not load track record"))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [days, minConf]);

  const axis = isDark ? "#94a3b8" : "#64748b";
  const grid = isDark ? "rgba(148,163,184,0.12)" : "rgba(100,116,139,0.15)";
  const tooltipStyle = { background: isDark ? "#0f172a" : "#ffffff", border: `1px solid ${grid}`, borderRadius: 8, fontSize: 12 };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Transparency</p>
          <h1 className="text-2xl font-bold text-foreground">Model Track Record</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Every FinTrack prediction is checked against the real BTC price 3 hours after the news. These are live, verified results — not training scores.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-card-border p-0.5 text-xs font-semibold" role="group" aria-label="Period">
            {[7, 30, 90].map((d) => (
              <button key={d} type="button" onClick={() => setDays(d)} aria-pressed={days === d} className={`rounded-md px-3 py-1.5 transition-colors ${days === d ? "bg-primary text-white" : "text-muted hover:text-foreground"}`}>
                {d} days
              </button>
            ))}
          </div>
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-card-border px-2 py-1 text-xs text-muted">
            Min. confidence
            <select value={minConf} onChange={(e) => setMinConf(Number(e.target.value))} className="bg-transparent font-semibold text-foreground outline-none">
              {[0, 50, 60, 70].map((v) => <option key={v} value={v} className="bg-card">{v ? `≥ ${v}%` : "All calls"}</option>)}
            </select>
          </label>
        </div>
      </header>

      {loading && !data ? (
        <AppLoader label="Loading verified predictions…" />
      ) : error ? (
        <p className="rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">{error}</p>
      ) : data ? (
        <>
          <div className={`space-y-1 rounded-xl border border-primary/20 bg-primary/5 p-4 text-xs text-muted transition-opacity ${loading ? "opacity-60" : ""}`}>
            <p className="flex items-start gap-2"><Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><span><strong className="text-foreground">How predictions are scored.</strong> {data.ruleText} The strict 3-hour accuracy (price exactly 3 hours later, ±1% neutral band) is shown next to it.</span></p>
            <p className="pl-6">
              Showing predictions published in the last {data.days} days
              {data.firstPublishedAt ? ` (records available from ${new Date(data.firstPublishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })} to ${new Date(data.lastPublishedAt || data.firstPublishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}, so longer periods can include the same rows)` : ""}.
              {data.minConfidence > 0 && data.coverage ? ` Confidence filter ≥ ${data.minConfidence}%: the model abstains on the rest, keeping ${data.coverage.kept} of ${data.coverage.total} calls (${fmtPct(data.coverage.coveragePct)} coverage).` : ""}
            </p>
          </div>

          <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: "Directional hit rate", value: fmtPct(data.directionalRule?.hitRateDecided), sub: `${data.directionalRule?.hits ?? 0} hits · ${data.directionalRule?.misses ?? 0} misses · ${data.directionalRule?.flat ?? 0} flat (${data.directionalRule?.thresholdPct ?? 0.01}% rule)` },
              { label: "Opposite call would score", value: fmtPct(data.directionalRule?.oppositeCallHitRate), sub: `baseline for this rule: BTC also moved ${data.directionalRule?.thresholdPct ?? 0.01}% the other way in 3h` },
              { label: "Neutral calls held", value: fmtPct(data.directionalRule?.neutralHitRate), sub: `${data.directionalRule?.neutralCalls ?? 0} neutral calls stayed in band 3h` },
              { label: "Strict 3h accuracy", value: fmtPct(data.accuracy), sub: `${data.scored.toLocaleString()} verified · baseline ${fmtPct(data.baselineAccuracy)}` },
            ].map((s) => (
              <div key={s.label} className="fade-up rounded-xl border border-card-border bg-card p-4 transition-transform hover:-translate-y-0.5">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{s.label}</p>
                <p className="mt-1 text-2xl font-bold text-foreground">{s.value}</p>
                <p className="mt-1 text-[11px] text-muted">{s.sub}</p>
              </div>
            ))}
          </section>

          <section className="grid grid-cols-2 gap-3 md:grid-cols-3">
            {[
              { label: "Always-majority baseline", value: fmtPct(data.baselineAccuracy), sub: "accuracy of guessing the most common outcome" },
              { label: "Balanced accuracy", value: fmtPct(data.balancedAccuracy), sub: "average recall over the 3 directions" },
              { label: "Strict 3h Bull/Bear hit rate", value: fmtPct(data.directionalHitRate), sub: `${data.directionalSignals} bullish/bearish calls at the 3h mark` },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-card-border bg-card p-4">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{s.label}</p>
                <p className="mt-1 text-2xl font-bold text-foreground">{s.value}</p>
                <p className="mt-1 text-[11px] text-muted">{s.sub}</p>
              </div>
            ))}
          </section>

          {data.scored === 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-card-border bg-card p-4 text-sm text-muted">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              No predictions have been verified in this period yet. The pipeline verifies each prediction 3 hours after the news is published; results appear here automatically.
            </div>
          )}

          <section className="grid gap-6 lg:grid-cols-2">
            <div className="rounded-2xl border border-card-border bg-card p-5">
              <h2 className="text-sm font-bold text-foreground">Daily accuracy</h2>
              <p className="mb-3 text-xs text-muted">Share of verified predictions that matched the actual 3-hour direction</p>
              <div className="h-60">
                {data.byDay.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={data.byDay} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                      <CartesianGrid stroke={grid} vertical={false} />
                      <XAxis dataKey="date" tick={{ fontSize: 11, fill: axis }} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: axis }} unit="%" />
                      <Tooltip contentStyle={tooltipStyle} formatter={(v, _n, p: any) => [`${v}% of ${p.payload.total}`, "Accuracy"]} />
                      <Line type="monotone" dataKey="accuracy" stroke="var(--primary)" strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} connectNulls />
                    </LineChart>
                  </ResponsiveContainer>
                ) : (
                  <p className="pt-20 text-center text-xs text-muted">No data yet</p>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-card-border bg-card p-5">
              <h2 className="text-sm font-bold text-foreground">Accuracy by model confidence</h2>
              <p className="mb-3 text-xs text-muted">Higher-confidence predictions should be right more often</p>
              <div className="h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.confidenceBuckets} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                    <CartesianGrid stroke={grid} vertical={false} />
                    <XAxis dataKey="range" tick={{ fontSize: 11, fill: axis }} />
                    <YAxis domain={[0, 100]} tick={{ fontSize: 11, fill: axis }} unit="%" />
                    <Tooltip contentStyle={tooltipStyle} formatter={(v, _n, p: any) => [v === null ? "no data" : `${v}% (${p.payload.count} predictions)`, "Accuracy"]} />
                    <Bar dataKey="accuracy" fill="var(--primary)" radius={[4, 4, 0, 0]} maxBarSize={44} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </section>

          <section className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
            <div className="rounded-2xl border border-card-border bg-card p-5">
              <h2 className="text-sm font-bold text-foreground">Confusion matrix</h2>
              <p className="mb-3 text-xs text-muted">Rows: what the model predicted · Columns: what BTC actually did (±1% in 3h for the current model, ±0.5% for older predictions)</p>
              <table className="w-full text-center text-xs">
                <thead>
                  <tr className="text-muted">
                    <th className="py-2 text-left">Predicted ↓ / Actual →</th>
                    {DIRS.map((d) => <th key={d} className="py-2">{d}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {data.confusion.map((row) => (
                    <tr key={row.predicted} className="border-t border-card-border">
                      <td className="py-2 text-left font-semibold text-foreground">{row.predicted}</td>
                      {DIRS.map((d) => (
                        <td key={d} className={`py-2 ${row.predicted === d ? "font-bold text-success" : "text-foreground"}`}>
                          {row[d]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-3 text-[11px] text-muted">Diagonal (green) = correct predictions.</p>
              {data.avgSignalReturn3hPct !== null && (
                <p className="mt-3 text-xs text-muted">
                  Following every Bullish/Bearish signal for 3 hours would have averaged{" "}
                  <strong className={data.avgSignalReturn3hPct >= 0 ? "text-success" : "text-danger"}>
                    {data.avgSignalReturn3hPct >= 0 ? "+" : ""}
                    {data.avgSignalReturn3hPct}%
                  </strong>{" "}
                  per trade before fees.
                </p>
              )}
            </div>

            <div className="rounded-2xl border border-card-border bg-card p-5">
              <h2 className="text-sm font-bold text-foreground">By news source</h2>
              <p className="mb-3 text-xs text-muted">Sources with the most verified predictions</p>
              {data.bySource.length ? (
                <table className="w-full text-xs">
                  <thead className="text-muted"><tr><th className="py-1.5 text-left">Source</th><th className="text-right">Verified</th><th className="text-right">Accuracy</th></tr></thead>
                  <tbody>
                    {data.bySource.map((s) => (
                      <tr key={s.name} className="border-t border-card-border">
                        <td className="py-1.5 text-foreground">{s.name}</td>
                        <td className="text-right text-muted">{s.total}</td>
                        <td className="text-right font-semibold text-foreground">{fmtPct(s.accuracy)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="text-xs text-muted">No data yet</p>
              )}
            </div>
          </section>

          <section className="rounded-2xl border border-card-border bg-card p-5">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-foreground"><Target className="h-4 w-4 text-primary" /> Latest verified predictions</h2>
            {data.recent.length ? (
              <div className="space-y-2">
                {data.recent.map((r, i) => (
                  <div key={i} className="flex flex-col gap-1 rounded-lg border border-card-border bg-background/50 px-3 py-2 text-xs md:flex-row md:items-center md:justify-between">
                    <span className="line-clamp-1 text-foreground md:max-w-[55%]">{r.title || "(headline not stored)"}</span>
                    <span className="flex flex-wrap items-center gap-3 text-muted">
                      <span>Predicted <strong className="text-foreground">{r.predicted || "—"}</strong></span>
                      <span>Actual <strong className="text-foreground">{r.actual}</strong> ({r.return3hPct >= 0 ? "+" : ""}{r.return3hPct.toFixed(2)}%)</span>
                      {r.directionalOutcome === "HIT" ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-success"><CheckCircle2 className="h-3.5 w-3.5" /> Hit{r.directionalMinutes !== null && r.directionalMinutes < 180 ? ` in ${r.directionalMinutes}m` : ""}</span>
                      ) : r.directionalOutcome === "MISS" ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-danger"><XCircle className="h-3.5 w-3.5" /> Miss</span>
                      ) : r.directionalOutcome === "FLAT" ? (
                        <span className="font-semibold text-muted">Flat</span>
                      ) : null}
                      {typeof r.bestMovePct === "number" && r.predicted !== "NEUTRAL" ? (
                        <span title="Furthest move in the predicted direction inside the 3-hour window">Best {r.bestMovePct.toFixed(2)}%{typeof r.bestMoveMinutes === "number" ? ` at ${r.bestMoveMinutes}m` : ""}</span>
                      ) : null}
                      <span title="Strict 3-hour rule">3h: {r.correct === true ? "✓" : r.correct === false ? "✗" : "—"}</span>
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-muted">Nothing verified yet in this period.</p>
            )}
          </section>

          {data.offlineModel && (
            <p className="text-xs text-muted">
              For comparison, the deployed XGBoost model ({data.offlineModel.version || "current"}) scored{" "}
              {data.offlineModel.directionAccuracy !== null ? `${(Number(data.offlineModel.directionAccuracy) * 100).toFixed(1)}%` : "—"} direction accuracy on its offline test set
              {data.offlineModel.directionBaseline != null ? ` (always-Neutral baseline ${(Number(data.offlineModel.directionBaseline) * 100).toFixed(1)}%` : ""}
              {data.offlineModel.directionBaseline != null && data.offlineModel.balancedAccuracy != null ? `, balanced accuracy ${(Number(data.offlineModel.balancedAccuracy) * 100).toFixed(1)}%)` : data.offlineModel.directionBaseline != null ? ")" : ""}
              {data.offlineModel.trainSamples ? ` (trained on ${Number(data.offlineModel.trainSamples).toLocaleString()} events)` : ""}. Predictions are probabilistic and not financial advice.
            </p>
          )}
        </>
      ) : null}
    </div>
  );
}
