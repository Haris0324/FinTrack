"use client";
import { confirmDialog } from "@/components/ui/ConfirmDialog";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import { Bot, FlaskConical, Loader2, RotateCcw, TrendingDown, TrendingUp, X } from "lucide-react";
import AppLoader from "@/components/ui/AppLoader";

type Account = {
  startingBalanceUsd: number;
  cashUsd: number;
  lockedUsd: number;
  btc: number;
  lockedBtc: number;
  btcTotal: number;
  costBasisUsd: number;
  avgEntryPrice: number | null;
  btcValueUsd: number | null;
  equityUsd: number | null;
  unrealizedPnlUsd: number | null;
  realizedPnlUsd: number;
  feesPaidUsd: number;
  totalReturnPct: number | null;
};
type Trade = { _id: string; side: "BUY" | "SELL"; orderType?: string; btcQty: number; priceUsd: number; notionalUsd: number; feeUsd: number; realizedPnlUsd: number; followedSignal: boolean; createdAt: string; signal?: { predictedDirection: string } | null };
type Order = { _id: string; side: "BUY" | "SELL"; type: "LIMIT" | "STOP"; qtyBtc: number; price: number; createdAt: string };
type Signal = { title: string; predictedDirection: string; estimatedPriceChangePct: string; impact: string; confidence: number | null; publishedAt: string | null } | null;
type OrderType = "MARKET" | "LIMIT" | "STOP";

const usd = (n: number | null | undefined, d = 2) =>
  n === null || n === undefined ? "—" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const signed = (n: number | null | undefined) => (n === null || n === undefined ? "text-foreground" : n >= 0 ? "text-success" : "text-danger");

export default function PaperTradingPage() {
  const [loading, setLoading] = useState(true);
  const [price, setPrice] = useState<number | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [stats, setStats] = useState<{ trades: number; winRatePct: number | null; sells: number; signalTrades: number; signalRealizedPnlUsd: number } | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [signal, setSignal] = useState<Signal>(null);
  const [fee, setFee] = useState(0.1);
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [type, setType] = useState<OrderType>("MARKET");
  const [amount, setAmount] = useState("500"); // USDT for market buy / signal
  const [qty, setQty] = useState("0.01"); // BTC
  const [px, setPx] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"open" | "history">("open");

  const load = useCallback(async () => {
    const r = await fetch("/api/paper", { cache: "no-store" });
    const d = await r.json();
    if (r.ok) {
      setPrice(d.price);
      setAccount(d.account);
      setStats(d.stats);
      setTrades(d.trades);
      setOrders(d.openOrders || []);
      setSignal(d.signal);
      setFee(d.feeRatePct);
    } else toast.error(d.error || "Could not load demo account");
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (price && !px) setPx(String(Math.round(price)));
  }, [price, px]);

  const post = async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch("/api/paper", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const d = await r.json();
      if (!r.ok) toast.error(d.error || "Order failed");
      else toast.success(d.message);
      await load();
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (type === "MARKET") return post(side === "BUY" ? { side, type, amountUsd: Number(amount) } : { side, type, qtyBtc: Number(qty) });
    return post({ side, type, qtyBtc: Number(qty), price: Number(px) });
  };

  const reset = async () => {
    if (!(await confirmDialog({ title: "Reset demo account?", message: "The demo wallet goes back to 10,000 USDT + 0.1 BTC, and all orders, positions and history are deleted.", confirmLabel: "Reset", tone: "danger" }))) return;
    await post({ action: "reset" });
  };

  const setPctOfBalance = (p: number) => {
    if (!account || !price) return;
    if (side === "SELL") setQty(String(Math.floor(account.btc * p * 1e6) / 1e6));
    else if (type === "MARKET") setAmount(String(Math.floor(account.cashUsd * p * 100) / 100));
    else setQty(String(Math.floor(((account.cashUsd * p) / ((Number(px) || price) * (1 + fee / 100))) * 1e6) / 1e6));
  };

  if (loading) return <AppLoader label="Loading demo account…" />;

  const estTotal = type === "MARKET" ? (side === "BUY" ? Number(amount) : Number(qty) * (price || 0)) : Number(qty) * Number(px);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="fade-up">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Risk-free practice</p>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground"><FlaskConical className="h-6 w-6 text-primary" /> Demo Spot Account</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            A simulated BTC/USDT spot account at the live market price: market, limit and stop orders, open orders you can cancel, and a {fee}% fee per fill. Limit and stop orders fill when the real market trades through their price. No real funds are used.
          </p>
        </div>
        <button type="button" onClick={() => void reset()} className="inline-flex items-center gap-1.5 self-start rounded-lg border border-card-border px-3 py-2 text-xs font-semibold text-muted transition-colors hover:text-foreground">
          <RotateCcw className="h-3.5 w-3.5" /> Reset account
        </button>
      </header>

      {account && (
        <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { label: "Portfolio value", value: usd(account.equityUsd), cls: "text-foreground", sub: `started at ${usd(account.startingBalanceUsd, 0)}` },
            { label: "Total return", value: account.totalReturnPct === null ? "—" : `${account.totalReturnPct >= 0 ? "+" : ""}${account.totalReturnPct}%`, cls: signed(account.totalReturnPct), sub: `fees paid ${usd(account.feesPaidUsd)}` },
            { label: "USDT", value: account.cashUsd.toLocaleString(undefined, { maximumFractionDigits: 2 }), cls: "text-foreground", sub: `free · ${account.lockedUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} in orders` },
            { label: "BTC", value: account.btc.toFixed(6), cls: "text-foreground", sub: `free · ${account.lockedBtc.toFixed(6)} in orders${account.avgEntryPrice ? ` · avg ${usd(account.avgEntryPrice, 0)}` : ""}` },
          ].map((s, i) => (
            <div key={s.label} className="fade-up rounded-xl border border-card-border bg-card p-4 transition-transform hover:-translate-y-0.5" style={{ ["--d" as string]: `${i * 60}ms` }}>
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
                  disabled={busy || signal.predictedDirection === "NEUTRAL" || (signal.predictedDirection === "BEARISH" && !!account && account.btc * (price || 0) < 10)}
                  onClick={() => void post({ followSignal: true, amountUsd: Number(amount) })}
                  className="mt-3 w-full rounded-lg bg-primary py-2.5 text-sm font-bold text-white transition-colors hover:bg-primary-hover disabled:opacity-50"
                >
                  {signal.predictedDirection === "NEUTRAL"
                    ? "Neutral — no trade suggested"
                    : signal.predictedDirection === "BEARISH" && account && account.btc * (price || 0) < 10
                    ? "Bearish — no free BTC to sell (spot, no shorting)"
                    : `Follow signal: market ${signal.predictedDirection === "BULLISH" ? "buy" : "sell"} $${Number(amount) || 0}`}
                </button>
                {signal.predictedDirection === "BEARISH" && <p className="mt-2 text-[11px] text-muted">On a spot account a bearish signal sells BTC you hold (up to the amount). It cannot open a short.</p>}
              </>
            ) : (
              <p className="mt-2 text-xs text-muted">No prediction available yet — the pipeline publishes one with every analysed article.</p>
            )}
          </div>

          <div className="space-y-3 rounded-2xl border border-card-border bg-card p-5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-foreground">Place order · BTC/USDT</h2>
              <span className="text-xs text-muted">Last {usd(price)}</span>
            </div>
            <div className="grid grid-cols-2 gap-1 rounded-lg border border-card-border p-0.5 text-xs font-bold">
              {(["BUY", "SELL"] as const).map((s) => (
                <button key={s} type="button" onClick={() => setSide(s)} className={`rounded-md py-2 transition-colors ${side === s ? (s === "BUY" ? "bg-success text-white" : "bg-danger text-white") : "text-muted"}`}>
                  {s === "BUY" ? <TrendingUp className="mr-1 inline h-3.5 w-3.5" /> : <TrendingDown className="mr-1 inline h-3.5 w-3.5" />}
                  {s === "BUY" ? "Buy" : "Sell"}
                </button>
              ))}
            </div>
            <div className="flex gap-4 border-b border-card-border text-xs font-semibold" role="tablist">
              {(["MARKET", "LIMIT", "STOP"] as const).map((t) => (
                <button key={t} type="button" role="tab" aria-selected={type === t} onClick={() => setType(t)} className={`-mb-px border-b-2 pb-2 transition-colors ${type === t ? "border-primary text-primary" : "border-transparent text-muted hover:text-foreground"}`}>
                  {t === "STOP" ? "Stop" : t.charAt(0) + t.slice(1).toLowerCase()}
                </button>
              ))}
            </div>
            {type !== "MARKET" && (
              <label className="block text-[11px] text-muted">
                {type === "LIMIT" ? "Limit price (USDT)" : side === "SELL" ? "Stop price (USDT) — sells at market when BTC falls to this price" : "Stop price (USDT) — buys at market when BTC rises to this price"}
                <input value={px} onChange={(e) => setPx(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
              </label>
            )}
            {type === "MARKET" && side === "BUY" ? (
              <label className="block text-[11px] text-muted">
                Total (USDT, fee included)
                <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
              </label>
            ) : (
              <label className="block text-[11px] text-muted">
                Amount (BTC)
                <input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              {[0.25, 0.5, 0.75, 1].map((p) => (
                <button key={p} type="button" onClick={() => setPctOfBalance(p)} className="rounded-md border border-card-border px-2.5 py-1 text-xs text-muted transition-colors hover:text-foreground">{p * 100}%</button>
              ))}
            </div>
            <p className="text-[11px] text-muted">
              {estTotal > 0 ? `≈ ${usd(estTotal)} ${type === "MARKET" && side === "BUY" && price ? `(${(Number(amount) / (price * (1 + fee / 100))).toFixed(6)} BTC)` : ""}` : ""} · Available: {side === "BUY" ? `${account?.cashUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT` : `${account?.btc.toFixed(6)} BTC`}
            </p>
            <button type="button" disabled={busy} onClick={() => void submit()} className={`w-full rounded-lg py-2.5 text-sm font-bold text-white transition-opacity disabled:opacity-50 ${side === "BUY" ? "bg-success" : "bg-danger"}`}>
              {busy ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : `${type === "MARKET" ? "Market" : type === "LIMIT" ? "Limit" : "Stop"} ${side === "BUY" ? "Buy" : "Sell"} BTC`}
            </button>
          </div>

          {account && stats && (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Realized P&L</p><p className={`text-base font-bold ${signed(account.realizedPnlUsd)}`}>{usd(account.realizedPnlUsd)}</p></div>
              <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Unrealized P&L</p><p className={`text-base font-bold ${signed(account.unrealizedPnlUsd)}`}>{usd(account.unrealizedPnlUsd)}</p></div>
              <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Win rate (sells)</p><p className="text-base font-bold text-foreground">{stats.winRatePct === null ? "—" : `${stats.winRatePct}%`} <span className="text-[11px] font-normal text-muted">of {stats.sells}</span></p></div>
              <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Signal-following trades</p><p className="text-base font-bold text-foreground">{stats.signalTrades} <span className={`text-[11px] font-semibold ${signed(stats.signalRealizedPnlUsd)}`}>{usd(stats.signalRealizedPnlUsd)} realized</span></p></div>
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-card-border bg-card p-5">
          <div className="mb-3 flex gap-4 border-b border-card-border text-sm font-bold" role="tablist">
            <button type="button" role="tab" aria-selected={tab === "open"} onClick={() => setTab("open")} className={`-mb-px border-b-2 pb-2 transition-colors ${tab === "open" ? "border-primary text-foreground" : "border-transparent text-muted"}`}>Open orders ({orders.length})</button>
            <button type="button" role="tab" aria-selected={tab === "history"} onClick={() => setTab("history")} className={`-mb-px border-b-2 pb-2 transition-colors ${tab === "history" ? "border-primary text-foreground" : "border-transparent text-muted"}`}>Trade history</button>
          </div>
          {tab === "open" ? (
            orders.length === 0 ? (
              <p className="text-xs text-muted">No open orders. Limit and stop orders appear here until they fill or you cancel them.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] whitespace-nowrap text-left text-xs">
                  <thead className="text-[10px] uppercase text-muted">
                    <tr><th className="py-1.5">Placed</th><th>Type</th><th>Side</th><th className="text-right">Price</th><th className="text-right">BTC</th><th className="text-right">Total</th><th /></tr>
                  </thead>
                  <tbody>
                    {orders.map((o) => (
                      <tr key={o._id} className="border-t border-card-border/60">
                        <td className="py-1.5 text-muted">{new Date(o.createdAt).toLocaleString()}</td>
                        <td>{o.type === "STOP" ? "Stop" : "Limit"}</td>
                        <td className={`font-bold ${o.side === "BUY" ? "text-success" : "text-danger"}`}>{o.side}</td>
                        <td className="text-right">{usd(o.price)}</td>
                        <td className="text-right">{o.qtyBtc.toFixed(6)}</td>
                        <td className="text-right">{usd(o.qtyBtc * o.price)}</td>
                        <td className="text-right">
                          <button type="button" disabled={busy} onClick={() => void post({ action: "cancel", orderId: o._id })} className="inline-flex items-center gap-1 rounded border border-card-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-danger hover:text-danger">
                            <X className="h-3 w-3" /> Cancel
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : trades.length === 0 ? (
            <p className="text-xs text-muted">No trades yet. Try following the latest signal.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] whitespace-nowrap text-left text-xs">
                <thead className="text-[10px] uppercase text-muted">
                  <tr><th className="py-1.5">Time</th><th>Type</th><th>Side</th><th className="text-right">BTC</th><th className="text-right">Price</th><th className="text-right">Value</th><th className="text-right">P&L</th><th>Source</th></tr>
                </thead>
                <tbody>
                  {trades.map((t) => (
                    <tr key={t._id} className="border-t border-card-border/60">
                      <td className="py-1.5 text-muted">{new Date(t.createdAt).toLocaleString()}</td>
                      <td className="text-muted">{t.orderType ? t.orderType.charAt(0) + t.orderType.slice(1).toLowerCase() : "Market"}</td>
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
            Ready for an exchange account? Practise with test funds on the <Link href="/dashboard/exchange" className="text-primary hover:underline">Exchange Account</Link> page next. Simulated fills ignore slippage and order-book depth and are not financial advice.
          </p>
        </div>
      </section>
    </div>
  );
}
