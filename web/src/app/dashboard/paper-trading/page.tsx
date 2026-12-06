"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import { Bot, FlaskConical, Loader2, RotateCcw, TrendingDown, TrendingUp } from "lucide-react";

type Account = {
  startingBalanceUsd: number;
  cashUsd: number;
  btc: number;
  costBasisUsd: number;
  avgEntryPrice: number | null;
  btcValueUsd: number | null;
  equityUsd: number | null;
  unrealizedPnlUsd: number | null;
  realizedPnlUsd: number;
  feesPaidUsd: number;
  totalReturnPct: number | null;
};
type Trade = { _id: string; side: "BUY" | "SELL"; btcQty: number; priceUsd: number; notionalUsd: number; feeUsd: number; realizedPnlUsd: number; followedSignal: boolean; createdAt: string; signal?: { predictedDirection: string } | null };
type Signal = { title: string; predictedDirection: string; estimatedPriceChangePct: string; impact: string; confidence: number | null; publishedAt: string | null } | null;

const usd = (n: number | null | undefined, d = 2) =>
  n === null || n === undefined ? "—" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const signed = (n: number | null | undefined) => (n === null || n === undefined ? "text-foreground" : n >= 0 ? "text-success" : "text-danger");

export default function PaperTradingPage() {
  const [loading, setLoading] = useState(true);
  const [price, setPrice] = useState<number | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [stats, setStats] = useState<{ trades: number; winRatePct: number | null; sells: number; signalTrades: number; signalRealizedPnlUsd: number } | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [signal, setSignal] = useState<Signal>(null);
  const [fee, setFee] = useState(0.1);
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [amount, setAmount] = useState("500");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch("/api/paper", { cache: "no-store" });
    const d = await r.json();
    if (r.ok) {
      setPrice(d.price);
      setAccount(d.account);
      setStats(d.stats);
      setTrades(d.trades);
      setSignal(d.signal);
      setFee(d.feeRatePct);
    } else toast.error(d.error || "Could not load paper account");
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 20000);
    return () => clearInterval(t);
  }, [load]);

  const trade = async (opts: { followSignal?: boolean }) => {
    setBusy(true);
    const amt = Number(amount);
    const payload: Record<string, unknown> = opts.followSignal
      ? { followSignal: true, amountUsd: amt }
      : side === "BUY"
      ? { side, amountUsd: amt }
      : { side, amountUsd: amt };
    const r = await fetch("/api/paper", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) return void toast.error(d.error || "Trade failed");
    toast.success(d.message);
    await load();
  };

  const sellAll = async () => {
    if (!account?.btc) return;
    setBusy(true);
    const r = await fetch("/api/paper", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ side: "SELL", btcQty: account.btc }) });
    const d = await r.json();
    setBusy(false);
    if (!r.ok) return void toast.error(d.error || "Trade failed");
    toast.success(d.message);
    await load();
  };

  const reset = async () => {
    if (!window.confirm("Reset your paper account to $10,000 and delete its trade history?")) return;
    const r = await fetch("/api/paper", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "reset" }) });
    const d = await r.json();
    if (r.ok) toast.success(d.message);
    else toast.error(d.error || "Reset failed");
    await load();
  };

  if (loading) return <div className="flex items-center justify-center py-24 text-muted"><Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading paper account…</div>;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Risk-free practice</p>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground"><FlaskConical className="h-6 w-6 text-primary" /> Paper Trading Simulator</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Trade BTC with $10,000 of virtual money at the live market price ({fee}% fee per trade) and test whether following FinTrack&apos;s predictions would have made money. No real funds are used.
          </p>
        </div>
        <button type="button" onClick={() => void reset()} className="inline-flex items-center gap-1.5 self-start rounded-lg border border-card-border px-3 py-2 text-xs font-semibold text-muted hover:text-foreground">
          <RotateCcw className="h-3.5 w-3.5" /> Reset account
        </button>
      </header>

      {account && (
        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { label: "Portfolio value", value: usd(account.equityUsd), cls: "text-foreground", sub: `started with ${usd(account.startingBalanceUsd, 0)}` },
            { label: "Total return", value: account.totalReturnPct === null ? "—" : `${account.totalReturnPct >= 0 ? "+" : ""}${account.totalReturnPct}%`, cls: signed(account.totalReturnPct), sub: `fees paid ${usd(account.feesPaidUsd)}` },
            { label: "Cash", value: usd(account.cashUsd), cls: "text-foreground", sub: `BTC price ${usd(price)}` },
            { label: "BTC held", value: `${account.btc.toFixed(6)} BTC`, cls: "text-foreground", sub: account.avgEntryPrice ? `avg entry ${usd(account.avgEntryPrice)}` : "no open position" },
          ].map((s) => (
            <div key={s.label} className="rounded-xl border border-card-border bg-card p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{s.label}</p>
              <p className={`mt-1 text-xl font-bold ${s.cls}`}>{s.value}</p>
              <p className="mt-1 text-[11px] text-muted">{s.sub}</p>
            </div>
          ))}
        </section>
      )}

      <section className="grid gap-6 lg:grid-cols-[0.9fr_1.1fr]">
        <div className="space-y-4">
          <div className="rounded-2xl border border-primary/30 bg-gradient-to-br from-primary/10 to-card p-5">
            <h2 className="flex items-center gap-2 text-sm font-bold text-foreground"><Bot className="h-4 w-4 text-primary" /> Latest FinTrack signal</h2>
            {signal ? (
              <>
                <p className="mt-2 text-sm text-foreground">{signal.title}</p>
                <p className={`mt-2 text-lg font-bold ${signal.predictedDirection === "BULLISH" ? "text-success" : signal.predictedDirection === "BEARISH" ? "text-danger" : "text-muted"}`}>
                  {signal.predictedDirection} {signal.estimatedPriceChangePct}
                  {signal.confidence !== null && <span className="ml-2 text-xs font-medium text-muted">{signal.confidence}% model confidence</span>}
                </p>
                <p className="text-[11px] text-muted">{signal.impact}{signal.publishedAt ? ` · ${new Date(signal.publishedAt).toLocaleString()}` : ""}</p>
                <button
                  type="button"
                  disabled={busy || signal.predictedDirection === "NEUTRAL"}
                  onClick={() => void trade({ followSignal: true })}
                  className="mt-3 w-full rounded-lg bg-primary py-2.5 text-sm font-bold text-white hover:bg-primary-hover disabled:opacity-50"
                >
                  {signal.predictedDirection === "NEUTRAL" ? "Neutral — no trade suggested" : `Follow signal: ${signal.predictedDirection === "BULLISH" ? "buy" : "sell"} $${Number(amount) || 0}`}
                </button>
              </>
            ) : (
              <p className="mt-2 text-xs text-muted">No prediction available yet — the pipeline publishes one with every analysed article.</p>
            )}
          </div>

          <div className="space-y-3 rounded-2xl border border-card-border bg-card p-5">
            <h2 className="text-sm font-bold text-foreground">Manual trade</h2>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-card-border p-0.5 text-xs font-bold">
              {(["BUY", "SELL"] as const).map((s) => (
                <button key={s} type="button" onClick={() => setSide(s)} className={`rounded-md py-2 ${side === s ? (s === "BUY" ? "bg-success text-white" : "bg-danger text-white") : "text-muted"}`}>
                  {s === "BUY" ? <TrendingUp className="mr-1 inline h-3.5 w-3.5" /> : <TrendingDown className="mr-1 inline h-3.5 w-3.5" />}
                  {s === "BUY" ? "Buy" : "Sell"}
                </button>
              ))}
            </div>
            <label className="block text-[11px] text-muted">
              Amount (USD)
              <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
            </label>
            <div className="flex flex-wrap gap-2">
              {[100, 500, 1000, 2500].map((v) => (
                <button key={v} type="button" onClick={() => setAmount(String(v))} className="rounded-md border border-card-border px-2.5 py-1 text-xs text-muted hover:text-foreground">${v.toLocaleString()}</button>
              ))}
              {account && side === "BUY" && <button type="button" onClick={() => setAmount(String(Math.floor(account.cashUsd * 100) / 100))} className="rounded-md border border-card-border px-2.5 py-1 text-xs text-muted hover:text-foreground">Max</button>}
            </div>
            <p className="text-[11px] text-muted">{price && Number(amount) > 0 ? `≈ ${(Number(amount) / price).toFixed(6)} BTC at ${usd(price)}` : ""}</p>
            <div className="flex gap-2">
              <button type="button" disabled={busy || !(Number(amount) > 0)} onClick={() => void trade({})} className={`flex-1 rounded-lg py-2.5 text-sm font-bold text-white disabled:opacity-50 ${side === "BUY" ? "bg-success" : "bg-danger"}`}>
                {busy ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : side === "BUY" ? "Buy BTC" : "Sell BTC"}
              </button>
              {side === "SELL" && account && account.btc > 0 && (
                <button type="button" disabled={busy} onClick={() => void sellAll()} className="rounded-lg border border-danger/40 px-3 text-xs font-semibold text-danger hover:bg-danger/10 disabled:opacity-50">Sell all</button>
              )}
            </div>
          </div>

          {account && stats && (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Realized P&L</p><p className={`text-base font-bold ${signed(account.realizedPnlUsd)}`}>{usd(account.realizedPnlUsd)}</p></div>
              <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Unrealized P&L</p><p className={`text-base font-bold ${signed(account.unrealizedPnlUsd)}`}>{usd(account.unrealizedPnlUsd)}</p></div>
              <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Win rate (closed sells)</p><p className="text-base font-bold text-foreground">{stats.winRatePct === null ? "—" : `${stats.winRatePct}%`} <span className="text-[11px] font-normal text-muted">of {stats.sells}</span></p></div>
              <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Signal-following trades</p><p className="text-base font-bold text-foreground">{stats.signalTrades} <span className={`text-[11px] font-semibold ${signed(stats.signalRealizedPnlUsd)}`}>{usd(stats.signalRealizedPnlUsd)} realized</span></p></div>
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-card-border bg-card p-5">
          <h2 className="mb-3 text-sm font-bold text-foreground">Trade history</h2>
          {trades.length === 0 ? (
            <p className="text-xs text-muted">No paper trades yet. Try following the latest signal.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-[10px] uppercase text-muted">
                  <tr><th className="py-1.5">Time</th><th>Side</th><th className="text-right">BTC</th><th className="text-right">Price</th><th className="text-right">Value</th><th className="text-right">P&L</th><th>Source</th></tr>
                </thead>
                <tbody>
                  {trades.map((t) => (
                    <tr key={t._id} className="border-t border-card-border/60">
                      <td className="py-1.5 text-muted">{new Date(t.createdAt).toLocaleString()}</td>
                      <td className={`font-bold ${t.side === "BUY" ? "text-success" : "text-danger"}`}>{t.side}</td>
                      <td className="text-right">{t.btcQty.toFixed(6)}</td>
                      <td className="text-right">{usd(t.priceUsd)}</td>
                      <td className="text-right">{usd(t.notionalUsd)}</td>
                      <td className={`text-right ${t.side === "SELL" ? signed(t.realizedPnlUsd) : "text-muted"}`}>{t.side === "SELL" ? usd(t.realizedPnlUsd) : "—"}</td>
                      <td className="text-muted">{t.followedSignal ? `Signal (${t.signal?.predictedDirection || ""})` : "Manual"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-4 text-[11px] text-muted">
            Ready for real orders? Practise on the <Link href="/dashboard/exchange" className="text-primary hover:underline">Binance Testnet</Link> next. Simulated results ignore slippage and are not financial advice.
          </p>
        </div>
      </section>
    </div>
  );
}
