"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import { Bookmark, CheckCircle2, Clock, ExternalLink, Loader2, Search, Trash2, XCircle } from "lucide-react";

type Saved = {
  _id: string;
  articleId: string;
  title: string;
  link: string;
  source: string;
  sentiment: string;
  predictedDirection: string;
  estimatedPriceChangePct: string;
  impact: string;
  priceAtNews: number | null;
  publishedAt: string | null;
  note: string;
  actualDirection3h: string;
  actualReturn3hPct: number | null;
  createdAt: string;
};

export default function SavedNewsPage() {
  const [items, setItems] = useState<Saved[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [notes, setNotes] = useState<Record<string, string>>({});

  useEffect(() => {
    fetch("/api/saved", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        setItems(d.items || []);
        setNotes(Object.fromEntries((d.items || []).map((i: Saved) => [i._id, i.note || ""])));
      })
      .catch(() => toast.error("Could not load saved news"))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? items.filter((i) => `${i.title} ${i.source} ${i.note}`.toLowerCase().includes(s)) : items;
  }, [items, q]);

  const verified = items.filter((i) => i.actualDirection3h);
  const correct = verified.filter((i) => i.actualDirection3h === i.predictedDirection).length;

  const remove = async (id: string) => {
    const r = await fetch(`/api/saved?id=${id}`, { method: "DELETE" });
    if (r.ok) {
      setItems((x) => x.filter((i) => i._id !== id));
      toast.success("Removed");
    } else toast.error("Could not remove");
  };

  const saveNote = async (id: string) => {
    const r = await fetch("/api/saved", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, note: notes[id] || "" }) });
    if (r.ok) toast.success("Note saved");
    else toast.error("Could not save note");
  };

  if (loading) return <div className="flex items-center justify-center py-24 text-muted"><Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading…</div>;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Research library</p>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground"><Bookmark className="h-6 w-6 text-primary" /> Saved News</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Articles you bookmark are kept here with their prediction, even after the live feed removes them (after 24 h). Once the 3-hour result is verified it appears next to the prediction.
          </p>
        </div>
        {verified.length > 0 && (
          <div className="rounded-xl border border-card-border bg-card px-4 py-2 text-xs text-muted">
            Your saved predictions: <strong className="text-foreground">{correct}/{verified.length}</strong> correct
          </div>
        )}
      </header>

      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search saved headlines, sources, notes…" className="w-full rounded-lg border border-card-border bg-card py-2 pl-9 pr-3 text-sm text-foreground focus:border-primary focus:outline-none" />
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-card-border bg-card p-8 text-center text-sm text-muted">
          {items.length ? "Nothing matches your search." : <>No saved articles yet. Use the bookmark icon on news in the <Link href="/dashboard" className="text-primary hover:underline">dashboard</Link>.</>}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((i) => {
            const isCorrect = i.actualDirection3h ? i.actualDirection3h === i.predictedDirection : null;
            return (
              <article key={i._id} className="space-y-3 rounded-2xl border border-card-border bg-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-foreground">{i.title}</h2>
                    <p className="mt-1 text-xs text-muted">
                      {i.source}
                      {i.publishedAt ? ` · ${new Date(i.publishedAt).toLocaleString()}` : ""}
                      {i.priceAtNews ? ` · BTC $${Math.round(i.priceAtNews).toLocaleString()} at news` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {i.link && <a href={i.link} target="_blank" rel="noopener noreferrer" title="Open article" className="text-muted hover:text-primary"><ExternalLink className="h-4 w-4" /></a>}
                    <button type="button" title="Remove" onClick={() => void remove(i._id)} className="text-muted hover:text-danger"><Trash2 className="h-4 w-4" /></button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-md border border-card-border px-2 py-0.5 text-muted">Sentiment {i.sentiment || "—"}</span>
                  <span className="rounded-md border border-card-border px-2 py-0.5 text-muted">{i.impact || "—"}</span>
                  <span className="rounded-md border border-card-border px-2 py-0.5 font-semibold text-foreground">Predicted {i.predictedDirection || "—"} {i.estimatedPriceChangePct}</span>
                  {i.actualDirection3h ? (
                    <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-semibold ${isCorrect ? "bg-success/10 text-success" : "bg-danger/10 text-danger"}`}>
                      {isCorrect ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                      Actual {i.actualDirection3h}
                      {i.actualReturn3hPct !== null ? ` (${i.actualReturn3hPct >= 0 ? "+" : ""}${i.actualReturn3hPct.toFixed(2)}%)` : ""}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-muted"><Clock className="h-3.5 w-3.5" /> 3h result pending</span>
                  )}
                </div>
                <div className="flex gap-2">
                  <input
                    value={notes[i._id] ?? ""}
                    onChange={(e) => setNotes((n) => ({ ...n, [i._id]: e.target.value }))}
                    maxLength={500}
                    placeholder="Add a private note…"
                    className="flex-1 rounded-lg border border-card-border bg-background px-3 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                  <button type="button" disabled={(notes[i._id] ?? "") === (i.note || "")} onClick={() => { void saveNote(i._id); setItems((x) => x.map((y) => (y._id === i._id ? { ...y, note: notes[i._id] || "" } : y))); }} className="rounded-lg border border-card-border px-3 text-xs font-semibold text-foreground hover:bg-background disabled:opacity-40">
                    Save note
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
