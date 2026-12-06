"use client";

import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { BellRing, Crosshair, ExternalLink, Loader2, Plus, Tag, Trash2, X } from "lucide-react";

type Target = {
  _id: string;
  direction: "above" | "below";
  targetPrice: number;
  priceAtCreation: number | null;
  note: string;
  status: "active" | "triggered" | "cancelled";
  triggeredAt?: string;
  triggeredPrice?: number;
  createdAt: string;
};
type Match = { keyword: string; id: string; title: string; link: string; source: string; predictedDirection: string; estimatedPriceChangePct: string; impact: string; publishedAt: string | null };

const usd = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `$${Math.round(n).toLocaleString()}`);
const SUGGESTED = ["ETF", "SEC", "BlackRock", "Fed", "halving", "MicroStrategy", "hack", "regulation"];

export default function WatchlistPage() {
  const [price, setPrice] = useState<number | null>(null);
  const [targets, setTargets] = useState<Target[]>([]);
  const [targetInput, setTargetInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [savingTarget, setSavingTarget] = useState(false);

  const [keywords, setKeywords] = useState<string[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [matches, setMatches] = useState<Match[]>([]);
  const [kwInput, setKwInput] = useState("");
  const [savingKw, setSavingKw] = useState(false);
  const [loading, setLoading] = useState(true);

  const loadTargets = useCallback(async () => {
    const r = await fetch("/api/price-targets", { cache: "no-store" });
    const d = await r.json();
    if (r.ok) {
      setPrice(d.price);
      setTargets(d.targets);
    }
  }, []);
  const loadWatchlist = useCallback(async () => {
    const r = await fetch("/api/watchlist", { cache: "no-store" });
    const d = await r.json();
    if (r.ok) {
      setKeywords(d.keywords);
      setCounts(d.counts);
      setMatches(d.matches);
    }
  }, []);

  useEffect(() => {
    Promise.all([loadTargets(), loadWatchlist()]).finally(() => setLoading(false));
    const t = setInterval(() => void loadTargets(), 30000);
    return () => clearInterval(t);
  }, [loadTargets, loadWatchlist]);

  const addTarget = async () => {
    setSavingTarget(true);
    const r = await fetch("/api/price-targets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetPrice: Number(targetInput.replace(/[$,\s]/g, "")), note: noteInput }),
    });
    const d = await r.json();
    setSavingTarget(false);
    if (!r.ok) return void toast.error(d.error || "Could not add target");
    toast.success(d.message);
    setTargetInput("");
    setNoteInput("");
    await loadTargets();
  };

  const removeTarget = async (id: string) => {
    const r = await fetch(`/api/price-targets?id=${id}`, { method: "DELETE" });
    const d = await r.json();
    if (r.ok) {
      toast.success(d.message);
      setTargets((t) => t.filter((x) => x._id !== id));
    } else toast.error(d.error || "Could not remove");
  };

  const saveKeywords = async (next: string[]) => {
    setSavingKw(true);
    const r = await fetch("/api/watchlist", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keywords: next }) });
    const d = await r.json();
    setSavingKw(false);
    if (!r.ok) return void toast.error(d.error || "Could not save watchlist");
    setKeywords(d.keywords);
    toast.success(d.message);
    await loadWatchlist();
  };

  const addKeyword = (k: string) => {
    const v = k.trim();
    if (v.length < 2) return void toast.error("Keywords need at least 2 characters");
    if (keywords.some((x) => x.toLowerCase() === v.toLowerCase())) return void toast.error("Already in your watchlist");
    if (keywords.length >= 20) return void toast.error("Maximum 20 keywords");
    setKwInput("");
    void saveKeywords([...keywords, v]);
  };

  const active = targets.filter((t) => t.status === "active");
  const triggered = targets.filter((t) => t.status === "triggered");

  if (loading) {
    return <div className="flex items-center justify-center py-24 text-muted"><Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading…</div>;
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header>
        <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Personal alerts</p>
        <h1 className="text-2xl font-bold text-foreground">Watchlist & Price Targets</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Get notified when BTC reaches a price you choose, or whenever a headline mentions something you follow. Alerts arrive in the bell, by Web Push and e-mail according to your notification settings.
        </p>
      </header>

      <section className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-4 rounded-2xl border border-card-border bg-card p-5">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-bold text-foreground"><Crosshair className="h-4 w-4 text-primary" /> BTC price targets</h2>
            <span className="text-xs text-muted">Now <strong className="text-foreground">{usd(price)}</strong></span>
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <input value={targetInput} onChange={(e) => setTargetInput(e.target.value)} inputMode="decimal" placeholder="Target price, e.g. 100000" className="min-w-0 rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
            <input value={noteInput} onChange={(e) => setNoteInput(e.target.value)} maxLength={120} placeholder="Note (optional)" className="min-w-0 rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
            <button type="button" disabled={savingTarget || !targetInput} onClick={() => void addTarget()} className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-bold text-white hover:bg-primary-hover disabled:opacity-50">
              {savingTarget ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add
            </button>
          </div>
          {targetInput && price && Number(targetInput.replace(/[$,\s]/g, "")) > 0 && (
            <p className="text-[11px] text-muted">
              Alert when BTC goes <strong className="text-foreground">{Number(targetInput.replace(/[$,\s]/g, "")) > price ? "above" : "below"}</strong> this level (
              {(((Number(targetInput.replace(/[$,\s]/g, "")) - price) / price) * 100).toFixed(2)}% from now).
            </p>
          )}

          <div className="space-y-2">
            {active.length === 0 && <p className="text-xs text-muted">No active targets.</p>}
            {active.map((t) => {
              const dist = price ? ((t.targetPrice - price) / price) * 100 : null;
              return (
                <div key={t._id} className="flex items-center justify-between rounded-lg border border-card-border bg-background/60 px-3 py-2 text-xs">
                  <div>
                    <p className="font-semibold text-foreground">{t.direction === "above" ? "Above" : "Below"} {usd(t.targetPrice)}</p>
                    <p className="text-muted">{dist !== null ? `${dist >= 0 ? "+" : ""}${dist.toFixed(2)}% away` : ""}{t.note ? ` · ${t.note}` : ""}</p>
                  </div>
                  <button type="button" title="Remove target" onClick={() => void removeTarget(t._id)} className="text-muted hover:text-danger"><Trash2 className="h-4 w-4" /></button>
                </div>
              );
            })}
          </div>

          {triggered.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Triggered</h3>
              <div className="space-y-1.5">
                {triggered.slice(0, 10).map((t) => (
                  <div key={t._id} className="flex items-center justify-between rounded-lg border border-success/30 bg-success/5 px-3 py-2 text-xs">
                    <span className="flex items-center gap-1.5 text-foreground"><BellRing className="h-3.5 w-3.5 text-success" /> {t.direction} {usd(t.targetPrice)} hit at {usd(t.triggeredPrice)}</span>
                    <span className="flex items-center gap-2 text-muted">
                      {t.triggeredAt ? new Date(t.triggeredAt).toLocaleString() : ""}
                      <button type="button" title="Clear" onClick={() => void removeTarget(t._id)} className="hover:text-danger"><X className="h-3.5 w-3.5" /></button>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="space-y-4 rounded-2xl border border-card-border bg-card p-5">
          <h2 className="flex items-center gap-2 text-sm font-bold text-foreground"><Tag className="h-4 w-4 text-primary" /> Keyword watchlist</h2>
          <p className="text-xs text-muted">Headlines containing these words always alert you — even if they are outside your impact, confidence or topic filters.</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addKeyword(kwInput);
            }}
            className="flex gap-2"
          >
            <input value={kwInput} onChange={(e) => setKwInput(e.target.value)} maxLength={40} placeholder="e.g. BlackRock" className="flex-1 rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
            <button type="submit" disabled={savingKw || !kwInput.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-bold text-white hover:bg-primary-hover disabled:opacity-50">
              {savingKw ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Add
            </button>
          </form>
          <div className="flex flex-wrap gap-2">
            {keywords.length === 0 && <span className="text-xs text-muted">No keywords yet. Suggestions:</span>}
            {keywords.map((k) => (
              <span key={k} className="inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                {k} <span className="text-[10px] text-muted">({counts[k] ?? 0})</span>
                <button type="button" title={`Remove ${k}`} onClick={() => void saveKeywords(keywords.filter((x) => x !== k))} className="hover:text-danger"><X className="h-3 w-3" /></button>
              </span>
            ))}
            {keywords.length === 0 &&
              SUGGESTED.map((k) => (
                <button key={k} type="button" onClick={() => addKeyword(k)} className="rounded-full border border-card-border px-3 py-1 text-xs text-muted hover:border-primary hover:text-primary">
                  + {k}
                </button>
              ))}
          </div>

          <div>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Matching headlines (last 24 h)</h3>
            {matches.length === 0 ? (
              <p className="text-xs text-muted">{keywords.length ? "No current headlines match your keywords." : "Add a keyword to see matches."}</p>
            ) : (
              <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                {matches.map((m) => (
                  <div key={m.id} className="rounded-lg border border-card-border bg-background/60 px-3 py-2 text-xs">
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-medium text-foreground">{m.title}</p>
                      {m.link && <a href={m.link} target="_blank" rel="noopener noreferrer" className="shrink-0 text-muted hover:text-primary" title="Open article"><ExternalLink className="h-3.5 w-3.5" /></a>}
                    </div>
                    <p className="mt-1 text-muted">
                      <span className="font-semibold text-primary">{m.keyword}</span> · {m.source} · {m.predictedDirection} {m.estimatedPriceChangePct}
                      {m.publishedAt ? ` · ${new Date(m.publishedAt).toLocaleString()}` : ""}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
