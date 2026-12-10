"use client";
import { confirmDialog } from "@/components/ui/ConfirmDialog";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import { Bot, FlaskConical, Loader2, Pencil, RotateCcw, TrendingDown, TrendingUp, Wallet, X } from "lucide-react";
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
  futuresMarginUsd: number;
  futuresUnrealizedPnlUsd: number;
};
type Trade = {
  _id: string; side: "BUY" | "SELL"; orderType?: string; market?: "SPOT" | "FUTURES"; action?: string | null; positionSide?: "LONG" | "SHORT" | null;
  leverage?: number | null; closeReason?: string | null; btcQty: number; priceUsd: number; notionalUsd: number; feeUsd: number; realizedPnlUsd: number;
  followedSignal: boolean; createdAt: string; signal?: { predictedDirection: string } | null;
};
type Order = { _id: string; market?: "SPOT" | "FUTURES"; side: "BUY" | "SELL"; type: "LIMIT" | "STOP"; qtyBtc: number; price: number; leverage?: number | null; marginUsd?: number | null; takeProfit?: number | null; stopLoss?: number | null; createdAt: string };
type Position = {
  _id: string; side: "LONG" | "SHORT"; qtyBtc: number; entryPrice: number; leverage: number; marginUsd: number; takeProfit: number | null; stopLoss: number | null;
  markPrice: number | null; notionalUsd: number | null; liquidationPrice: number; unrealizedPnlUsd: number | null; roePct: number | null; realizedPnlUsd: number; createdAt: string;
};
type ClosedPosition = { _id: string; side: "LONG" | "SHORT"; entryPrice: number; closePrice: number | null; leverage: number; realizedPnlUsd: number; closeReason: string | null; closedAt: string | null; createdAt: string };
type Futures = { takerFeePct: number; makerFeePct: number; maxLeverage: number; positions: Position[]; history: ClosedPosition[] };
type Signal = { title: string; predictedDirection: string; estimatedPriceChangePct: string; impact: string; confidence: number | null; publishedAt: string | null } | null;
type SpotType = "MARKET" | "LIMIT" | "STOP";

const usd = (n: number | null | undefined, d = 2) =>
  n === null || n === undefined || !Number.isFinite(n) ? "—" : `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`;
const pnlStr = (n: number | null | undefined) => (n === null || n === undefined ? "—" : `${n >= 0 ? "+" : "-"}${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`);
const signed = (n: number | null | undefined) => (n === null || n === undefined ? "text-foreground" : n >= 0 ? "text-success" : "text-danger");
const inputCls = "mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground transition-colors focus:border-primary focus:outline-none";
const reasonLabel: Record<string, string> = { MANUAL: "Closed manually", TAKE_PROFIT: "Take-profit", STOP_LOSS: "Stop-loss", LIQUIDATION: "Liquidated" };

function Tabs<T extends string>({ value, options, onChange, size = "sm" }: { value: T; options: Array<{ id: T; label: string }>; onChange: (v: T) => void; size?: "sm" | "md" }) {
  return (
    <div className={`flex gap-4 border-b border-card-border font-semibold ${size === "md" ? "text-sm" : "text-xs"}`} role="tablist">
      {options.map((o) => (
        <button key={o.id} type="button" role="tab" aria-selected={value === o.id} onClick={() => onChange(o.id)}
          className={`-mb-px border-b-2 pb-2 transition-colors ${value === o.id ? "border-primary text-foreground" : "border-transparent text-muted hover:text-foreground"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export default function PaperTradingPage() {
  const [loading, setLoading] = useState(true);
  const [price, setPrice] = useState<number | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [stats, setStats] = useState<{ trades: number; winRatePct: number | null; sells: number; signalTrades: number; signalRealizedPnlUsd: number } | null>(null);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [futures, setFutures] = useState<Futures | null>(null);
  const [signal, setSignal] = useState<Signal>(null);
  const [fee, setFee] = useState(0.1);
  const [busy, setBusy] = useState(false);
  const [market, setMarket] = useState<"SPOT" | "FUTURES">("SPOT");

  // spot form
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [type, setType] = useState<SpotType>("MARKET");
  const [amount, setAmount] = useState("500");
  const [qty, setQty] = useState("0.01");
  const [px, setPx] = useState("");
  const [spotTab, setSpotTab] = useState<"assets" | "open" | "history">("assets");

  // futures form
  const [fType, setFType] = useState<"MARKET" | "LIMIT">("MARKET");
  const [lev, setLev] = useState(10);
  const [margin, setMargin] = useState("100");
  const [fPx, setFPx] = useState("");
  const [useTpSl, setUseTpSl] = useState(false);
  const [tp, setTp] = useState("");
  const [sl, setSl] = useState("");
  const [futTab, setFutTab] = useState<"positions" | "open" | "history" | "trades">("positions");
  const [editing, setEditing] = useState<{ id: string; tp: string; sl: string } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/paper", { cache: "no-store" });
    const d = await r.json().catch(() => ({}));
    if (r.ok) {
      setPrice(d.price);
      setAccount(d.account);
      setStats(d.stats);
      setTrades(d.trades);
      setOrders(d.openOrders || []);
      setSignal(d.signal);
      setFee(d.feeRatePct);
      setFutures(d.futures || null);
    } else toast.error(d.error || "Could not load demo account");
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (price && !px) setPx(String(Math.round(price)));
    if (price && !fPx) setFPx(String(Math.round(price)));
  }, [price, px, fPx]);

  const post = async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      const r = await fetch("/api/paper", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) toast.error(d.error || "Order failed");
      else toast.success(d.message);
      await load();
      return r.ok;
    } finally {
      setBusy(false);
    }
  };

  const spotOrders = useMemo(() => orders.filter((o) => o.market !== "FUTURES"), [orders]);
  const futOrders = useMemo(() => orders.filter((o) => o.market === "FUTURES"), [orders]);
  const spotTrades = useMemo(() => trades.filter((t) => t.market !== "FUTURES"), [trades]);
  const futTrades = useMemo(() => trades.filter((t) => t.market === "FUTURES"), [trades]);
  const positions = futures?.positions || [];

  const submitSpot = () => {
    if (type === "MARKET") return post(side === "BUY" ? { side, type, amountUsd: Number(amount) } : { side, type, qtyBtc: Number(qty) });
    return post({ side, type, qtyBtc: Number(qty), price: Number(px) });
  };

  const openFutures = (s: "LONG" | "SHORT") =>
    post({
      action: "futuresOpen",
      side: s,
      type: fType,
      leverage: lev,
      marginUsd: Number(margin),
      price: fType === "LIMIT" ? Number(fPx) : undefined,
      takeProfit: useTpSl && tp ? Number(tp) : null,
      stopLoss: useTpSl && sl ? Number(sl) : null,
    });

  const reset = async () => {
    if (!(await confirmDialog({ title: "Reset demo account?", message: "The demo wallet goes back to 10,000 USDT + 0.1 BTC, and all spot orders, futures positions and history are deleted.", confirmLabel: "Reset", tone: "danger" }))) return;
    await post({ action: "reset" });
  };

  const closePos = async (p: Position, fraction = 1) => {
    const label = fraction < 1 ? `${fraction * 100}% of this` : "this";
    if (!(await confirmDialog({ title: `Close ${p.side.toLowerCase()} position?`, message: `Close ${label} ${p.leverage}x ${p.side.toLowerCase()} at the market price (about ${usd(price)}). Unrealized P&L now: ${pnlStr(p.unrealizedPnlUsd)}.`, confirmLabel: "Close at market", tone: "danger" }))) return;
    await post({ action: "futuresClose", positionId: p._id, fraction });
  };

  const closeAll = async () => {
    if (!(await confirmDialog({ title: "Close all positions?", message: `Close all ${positions.length} open futures positions at the market price.`, confirmLabel: "Close all", tone: "danger" }))) return;
    await post({ action: "futuresCloseAll" });
  };

  const sellAllSpot = async () => {
    if (!account || account.btc <= 0) return;
    if (!(await confirmDialog({ title: "Sell all BTC?", message: `Market-sell ${account.btc.toFixed(6)} free BTC at about ${usd(price)}.`, confirmLabel: "Sell all" }))) return;
    await post({ side: "SELL", type: "MARKET", qtyBtc: account.btc });
  };

  const setPctOfBalance = (p: number) => {
    if (!account || !price) return;
    if (side === "SELL") setQty(String(Math.floor(account.btc * p * 1e6) / 1e6));
    else if (type === "MARKET") setAmount(String(Math.floor(account.cashUsd * p * 100) / 100));
    else setQty(String(Math.floor(((account.cashUsd * p) / ((Number(px) || price) * (1 + fee / 100))) * 1e6) / 1e6));
  };

  if (loading) return <AppLoader label="Loading demo account…" />;

  const estTotal = type === "MARKET" ? (side === "BUY" ? Number(amount) : Number(qty) * (price || 0)) : Number(qty) * Number(px);
  const fRef = fType === "LIMIT" ? Number(fPx) || price || 0 : price || 0;
  const fSize = Number(margin) * lev;
  const fQty = fRef ? fSize / fRef : 0;
  const liqPreview = (s: "LONG" | "SHORT") => (fRef ? fRef * (s === "LONG" ? 1 - (1 / lev - 0.004) : 1 + (1 / lev - 0.004)) : null);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="fade-up">
          <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">Risk-free practice</p>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground"><FlaskConical className="h-6 w-6 text-primary" /> Demo Trading</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            Spot and USDT-margined futures on BTC/USDT at the live market price, sharing one demo wallet. Orders, TP/SL and liquidations are matched against real 1-minute prices. No real funds are used.
          </p>
        </div>
        <button type="button" onClick={() => void reset()} className="inline-flex items-center gap-1.5 self-start rounded-lg border border-card-border px-3 py-2 text-xs font-semibold text-muted transition-colors hover:text-foreground">
          <RotateCcw className="h-3.5 w-3.5" /> Reset account
        </button>
      </header>

      {account && (
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {[
            { label: "Total equity", value: usd(account.equityUsd), cls: "text-foreground", sub: `started at ${usd(account.startingBalanceUsd, 0)}` },
            { label: "Total return", value: account.totalReturnPct === null ? "—" : `${account.totalReturnPct >= 0 ? "+" : ""}${account.totalReturnPct}%`, cls: signed(account.totalReturnPct), sub: `realized ${pnlStr(account.realizedPnlUsd)}` },
            { label: "USDT (shared wallet)", value: account.cashUsd.toLocaleString(undefined, { maximumFractionDigits: 2 }), cls: "text-foreground", sub: `available · ${account.lockedUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} in orders` },
            { label: "Spot BTC", value: account.btcTotal.toFixed(6), cls: "text-foreground", sub: `${usd(account.btcValueUsd)} · uPnL ${pnlStr(account.unrealizedPnlUsd)}` },
            { label: "Futures", value: pnlStr(account.futuresUnrealizedPnlUsd), cls: signed(account.futuresUnrealizedPnlUsd), sub: `${positions.length} open · margin ${usd(account.futuresMarginUsd)}` },
          ].map((s, i) => (
            <div key={s.label} className="fade-up rounded-xl border border-card-border bg-card p-4 transition-transform hover:-translate-y-0.5" style={{ ["--d" as string]: `${i * 60}ms` }}>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">{s.label}</p>
              <p className={`mt-1 text-lg font-bold ${s.cls}`}>{s.value}</p>
              <p className="mt-1 text-[11px] text-muted">{s.sub}</p>
            </div>
          ))}
        </section>
      )}

      <div className="inline-flex rounded-xl border border-card-border bg-card p-1 text-sm font-bold" role="tablist" aria-label="Market">
        {(["SPOT", "FUTURES"] as const).map((m) => (
          <button key={m} type="button" role="tab" aria-selected={market === m} onClick={() => setMarket(m)}
            className={`rounded-lg px-5 py-2 transition-all ${market === m ? "bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-lg shadow-orange-500/20" : "text-muted hover:text-foreground"}`}>
            {m === "SPOT" ? "Spot" : `USDⓈ-M Futures${positions.length ? ` (${positions.length})` : ""}`}
          </button>
        ))}
      </div>

      {market === "SPOT" ? (
        <section className="grid gap-6 lg:grid-cols-[0.85fr_1.15fr]">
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
                      ? "Bearish — no spot BTC to sell"
                      : `Follow signal: market ${signal.predictedDirection === "BULLISH" ? "buy" : "sell"} $${Number(amount) || 0}`}
                  </button>
                  {signal.predictedDirection === "BEARISH" && (
                    <p className="mt-2 text-[11px] text-muted">Spot sells BTC you hold. To profit from a fall, open a short in <button type="button" className="text-primary hover:underline" onClick={() => setMarket("FUTURES")}>Futures</button>.</p>
                  )}
                </>
              ) : (
                <p className="mt-2 text-xs text-muted">No prediction available yet — the pipeline publishes one with every analysed article.</p>
              )}
            </div>

            <div className="space-y-3 rounded-2xl border border-card-border bg-card p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-foreground">Spot order · BTC/USDT</h2>
                <span className="text-xs text-muted">Last {usd(price)}</span>
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-card-border p-0.5 text-xs font-bold">
                {(["BUY", "SELL"] as const).map((s) => (
                  <button key={s} type="button" onClick={() => setSide(s)} className={`rounded-md py-2 transition-colors ${side === s ? (s === "BUY" ? "bg-success text-white" : "bg-danger text-white") : "text-muted hover:text-foreground"}`}>
                    {s === "BUY" ? <TrendingUp className="mr-1 inline h-3.5 w-3.5" /> : <TrendingDown className="mr-1 inline h-3.5 w-3.5" />}
                    {s === "BUY" ? "Buy" : "Sell"}
                  </button>
                ))}
              </div>
              <Tabs value={type} onChange={setType} options={[{ id: "MARKET", label: "Market" }, { id: "LIMIT", label: "Limit" }, { id: "STOP", label: side === "SELL" ? "Stop-loss" : "Stop" }]} />
              {type !== "MARKET" && (
                <label className="block text-[11px] text-muted">
                  {type === "LIMIT" ? "Limit price (USDT)" : side === "SELL" ? "Stop price (USDT): sells at market when BTC falls to this price" : "Stop price (USDT): buys at market when BTC rises to this price"}
                  <input value={px} onChange={(e) => setPx(e.target.value)} inputMode="decimal" className={inputCls} />
                </label>
              )}
              {type === "MARKET" && side === "BUY" ? (
                <label className="block text-[11px] text-muted">Total (USDT, fee included)<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" className={inputCls} /></label>
              ) : (
                <label className="block text-[11px] text-muted">Amount (BTC)<input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" className={inputCls} /></label>
              )}
              <div className="flex flex-wrap gap-2">
                {[0.25, 0.5, 0.75, 1].map((p) => (
                  <button key={p} type="button" onClick={() => setPctOfBalance(p)} className="rounded-md border border-card-border px-2.5 py-1 text-xs text-muted transition-colors hover:border-primary hover:text-foreground">{p * 100}%</button>
                ))}
              </div>
              <p className="text-[11px] text-muted">
                {estTotal > 0 ? `≈ ${usd(estTotal)} ${type === "MARKET" && side === "BUY" && price ? `(${(Number(amount) / (price * (1 + fee / 100))).toFixed(6)} BTC)` : ""} · ` : ""}
                Available: {side === "BUY" ? `${account?.cashUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT` : `${account?.btc.toFixed(6)} BTC`} · fee {fee}%
              </p>
              <button type="button" disabled={busy} onClick={() => void submitSpot()} className={`w-full rounded-lg py-2.5 text-sm font-bold text-white transition-all hover:brightness-110 disabled:opacity-50 ${side === "BUY" ? "bg-success" : "bg-danger"}`}>
                {busy ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : `${type === "MARKET" ? "Market" : type === "LIMIT" ? "Limit" : "Stop"} ${side === "BUY" ? "Buy" : "Sell"} BTC`}
              </button>
            </div>

            {account && stats && (
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Win rate (spot sells)</p><p className="text-base font-bold text-foreground">{stats.winRatePct === null ? "—" : `${stats.winRatePct}%`} <span className="text-[11px] font-normal text-muted">of {stats.sells}</span></p></div>
                <div className="rounded-xl border border-card-border bg-card p-3"><p className="text-muted">Signal-following trades</p><p className="text-base font-bold text-foreground">{stats.signalTrades} <span className={`text-[11px] font-semibold ${signed(stats.signalRealizedPnlUsd)}`}>{usd(stats.signalRealizedPnlUsd)} realized</span></p></div>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-card-border bg-card p-5">
            <Tabs size="md" value={spotTab} onChange={setSpotTab} options={[{ id: "assets", label: "Assets" }, { id: "open", label: `Open orders (${spotOrders.length})` }, { id: "history", label: "Trade history" }]} />
            <div className="mt-3">
              {spotTab === "assets" && account && (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] whitespace-nowrap text-left text-xs">
                    <thead className="text-[10px] uppercase text-muted"><tr><th className="py-1.5">Coin</th><th className="text-right">Total</th><th className="text-right">Available</th><th className="text-right">In orders</th><th className="text-right">Avg cost</th><th className="text-right">Value</th><th className="text-right">Unrealized P&L</th><th /></tr></thead>
                    <tbody>
                      <tr className="border-t border-card-border/60">
                        <td className="py-2 font-bold text-foreground">BTC</td>
                        <td className="text-right">{account.btcTotal.toFixed(6)}</td>
                        <td className="text-right">{account.btc.toFixed(6)}</td>
                        <td className="text-right">{account.lockedBtc.toFixed(6)}</td>
                        <td className="text-right">{usd(account.avgEntryPrice)}</td>
                        <td className="text-right">{usd(account.btcValueUsd)}</td>
                        <td className={`text-right font-semibold ${signed(account.unrealizedPnlUsd)}`}>
                          {pnlStr(account.unrealizedPnlUsd)}
                          {account.costBasisUsd > 0 && account.unrealizedPnlUsd !== null ? ` (${((account.unrealizedPnlUsd / account.costBasisUsd) * 100).toFixed(2)}%)` : ""}
                        </td>
                        <td className="text-right">
                          <button type="button" disabled={busy || account.btc * (price || 0) < 10} onClick={() => void sellAllSpot()} className="rounded border border-card-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-danger hover:text-danger disabled:opacity-40">Sell all</button>
                        </td>
                      </tr>
                      <tr className="border-t border-card-border/60">
                        <td className="py-2 font-bold text-foreground">USDT</td>
                        <td className="text-right">{(account.cashUsd + account.lockedUsd).toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                        <td className="text-right">{account.cashUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                        <td className="text-right">{account.lockedUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })}</td>
                        <td className="text-right">—</td>
                        <td className="text-right">{usd(account.cashUsd + account.lockedUsd)}</td>
                        <td className="text-right text-muted">—</td>
                        <td />
                      </tr>
                    </tbody>
                  </table>
                  <p className="mt-3 text-[11px] text-muted">Futures margin in use: {usd(account.futuresMarginUsd)} (comes from the same USDT wallet).</p>
                </div>
              )}
              {spotTab === "open" && (spotOrders.length === 0 ? (
                <p className="text-xs text-muted">No open orders. Limit and stop orders appear here until they fill or you cancel them.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] whitespace-nowrap text-left text-xs">
                    <thead className="text-[10px] uppercase text-muted"><tr><th className="py-1.5">Placed</th><th>Type</th><th>Side</th><th className="text-right">Price</th><th className="text-right">BTC</th><th className="text-right">Total</th><th className="text-right">Distance</th><th /></tr></thead>
                    <tbody>
                      {spotOrders.map((o) => (
                        <tr key={o._id} className="border-t border-card-border/60">
                          <td className="py-1.5 text-muted">{new Date(o.createdAt).toLocaleString()}</td>
                          <td>{o.type === "STOP" ? (o.side === "SELL" ? "Stop-loss" : "Stop") : "Limit"}</td>
                          <td className={`font-bold ${o.side === "BUY" ? "text-success" : "text-danger"}`}>{o.side}</td>
                          <td className="text-right">{usd(o.price)}</td>
                          <td className="text-right">{o.qtyBtc.toFixed(6)}</td>
                          <td className="text-right">{usd(o.qtyBtc * o.price)}</td>
                          <td className="text-right text-muted">{price ? `${(((o.price - price) / price) * 100).toFixed(2)}%` : "—"}</td>
                          <td className="text-right">
                            <button type="button" disabled={busy} onClick={() => void post({ action: "cancel", orderId: o._id })} className="inline-flex items-center gap-1 rounded border border-card-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-danger hover:text-danger"><X className="h-3 w-3" /> Cancel</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
              {spotTab === "history" && (spotTrades.length === 0 ? (
                <p className="text-xs text-muted">No spot trades yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] whitespace-nowrap text-left text-xs">
                    <thead className="text-[10px] uppercase text-muted"><tr><th className="py-1.5">Time</th><th>Type</th><th>Side</th><th className="text-right">BTC</th><th className="text-right">Price</th><th className="text-right">Value</th><th className="text-right">Fee</th><th className="text-right">Realized P&L</th><th>Source</th></tr></thead>
                    <tbody>
                      {spotTrades.map((t) => (
                        <tr key={t._id} className="border-t border-card-border/60">
                          <td className="py-1.5 text-muted">{new Date(t.createdAt).toLocaleString()}</td>
                          <td className="text-muted">{t.orderType ? t.orderType.charAt(0) + t.orderType.slice(1).toLowerCase() : "Market"}</td>
                          <td className={`font-bold ${t.side === "BUY" ? "text-success" : "text-danger"}`}>{t.side}</td>
                          <td className="text-right">{t.btcQty.toFixed(6)}</td>
                          <td className="text-right">{usd(t.priceUsd)}</td>
                          <td className="text-right">{usd(t.notionalUsd)}</td>
                          <td className="text-right text-muted">{usd(t.feeUsd)}</td>
                          <td className={`text-right ${t.side === "SELL" ? signed(t.realizedPnlUsd) : "text-muted"}`}>{t.side === "SELL" ? pnlStr(t.realizedPnlUsd) : "—"}</td>
                          <td className="text-muted">{t.followedSignal ? `Signal (${t.signal?.predictedDirection || ""})` : "Manual"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : (
        <section className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-[0.85fr_1.15fr]">
            <div className="space-y-3 rounded-2xl border border-card-border bg-card p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-foreground">BTCUSDT Perpetual · Isolated</h2>
                <span className="text-xs text-muted">Mark {usd(price)}</span>
              </div>
              <Tabs value={fType} onChange={setFType} options={[{ id: "MARKET", label: "Market" }, { id: "LIMIT", label: "Limit" }]} />
              <label className="block text-[11px] text-muted">
                <span className="flex justify-between"><span>Leverage</span><strong className="text-foreground">{lev}x</strong></span>
                <input type="range" min={1} max={futures?.maxLeverage || 125} value={lev} onChange={(e) => setLev(Number(e.target.value))} className="mt-2 w-full accent-orange-500" />
                <span className="mt-1 flex gap-1.5">
                  {[1, 5, 10, 20, 50, 100].map((l) => (
                    <button key={l} type="button" onClick={() => setLev(l)} className={`rounded-md border px-2 py-0.5 text-[10px] transition-colors ${lev === l ? "border-primary text-primary" : "border-card-border text-muted hover:text-foreground"}`}>{l}x</button>
                  ))}
                </span>
              </label>
              {fType === "LIMIT" && (
                <label className="block text-[11px] text-muted">Limit price (USDT)<input value={fPx} onChange={(e) => setFPx(e.target.value)} inputMode="decimal" className={inputCls} /></label>
              )}
              <label className="block text-[11px] text-muted">Margin (USDT)<input value={margin} onChange={(e) => setMargin(e.target.value)} inputMode="decimal" className={inputCls} /></label>
              <div className="flex flex-wrap gap-2">
                {[0.1, 0.25, 0.5, 1].map((p) => (
                  <button key={p} type="button" onClick={() => account && setMargin(String(Math.floor((account.cashUsd * p) / (1 + (lev * (futures?.takerFeePct || 0.05)) / 100) * 100) / 100))}
                    className="rounded-md border border-card-border px-2.5 py-1 text-xs text-muted transition-colors hover:border-primary hover:text-foreground">{p * 100}%</button>
                ))}
              </div>
              <label className="flex items-center gap-2 text-xs text-muted">
                <input type="checkbox" checked={useTpSl} onChange={(e) => setUseTpSl(e.target.checked)} className="accent-orange-500" /> TP/SL
              </label>
              {useTpSl && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-[11px] text-muted">Take-profit price<input value={tp} onChange={(e) => setTp(e.target.value)} inputMode="decimal" placeholder="optional" className={inputCls} /></label>
                  <label className="block text-[11px] text-muted">Stop-loss price<input value={sl} onChange={(e) => setSl(e.target.value)} inputMode="decimal" placeholder="optional" className={inputCls} /></label>
                </div>
              )}
              <div className="rounded-lg border border-card-border/70 bg-background/50 p-3 text-[11px] text-muted">
                <div className="flex justify-between"><span>Position size</span><span className="text-foreground">{fSize > 0 ? `${usd(fSize)} · ${fQty.toFixed(5)} BTC` : "—"}</span></div>
                <div className="flex justify-between"><span>Est. liq. price (long / short)</span><span className="text-foreground">{usd(liqPreview("LONG"), 0)} / {usd(liqPreview("SHORT"), 0)}</span></div>
                <div className="flex justify-between"><span>Fee</span><span className="text-foreground">{fType === "MARKET" ? futures?.takerFeePct : futures?.makerFeePct}% · {usd(fSize * ((fType === "MARKET" ? futures?.takerFeePct || 0.05 : futures?.makerFeePct || 0.02) / 100))}</span></div>
                <div className="flex justify-between"><span>Available</span><span className="text-foreground">{account?.cashUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} USDT</span></div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" disabled={busy} onClick={() => void openFutures("LONG")} className="rounded-lg bg-success py-2.5 text-sm font-bold text-white transition-all hover:brightness-110 disabled:opacity-50">
                  {busy ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : <><TrendingUp className="mr-1 inline h-4 w-4" />Open Long</>}
                </button>
                <button type="button" disabled={busy} onClick={() => void openFutures("SHORT")} className="rounded-lg bg-danger py-2.5 text-sm font-bold text-white transition-all hover:brightness-110 disabled:opacity-50">
                  {busy ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : <><TrendingDown className="mr-1 inline h-4 w-4" />Open Short</>}
                </button>
              </div>
              {signal && signal.predictedDirection !== "NEUTRAL" && (
                <p className="text-[11px] text-muted">Latest FinTrack signal: <strong className={signal.predictedDirection === "BULLISH" ? "text-success" : "text-danger"}>{signal.predictedDirection}</strong>{signal.confidence !== null ? ` (${signal.confidence}% confidence)` : ""}. Not financial advice.</p>
              )}
            </div>

            <div className="rounded-2xl border border-card-border bg-card p-5">
              <div className="flex items-start justify-between gap-2">
                <Tabs size="md" value={futTab} onChange={setFutTab} options={[
                  { id: "positions", label: `Positions (${positions.length})` },
                  { id: "open", label: `Open orders (${futOrders.length})` },
                  { id: "history", label: "Position history" },
                  { id: "trades", label: "Trade history" },
                ]} />
                {futTab === "positions" && positions.length > 1 && (
                  <button type="button" disabled={busy} onClick={() => void closeAll()} className="shrink-0 rounded border border-card-border px-2 py-1 text-[11px] text-muted transition-colors hover:border-danger hover:text-danger">Close all</button>
                )}
              </div>
              <div className="mt-3">
                {futTab === "positions" && (positions.length === 0 ? (
                  <p className="text-xs text-muted">No open positions. Open a long or short on the left; you can hold several at once.</p>
                ) : (
                  <div className="space-y-3">
                    {positions.map((p) => (
                      <div key={p._id} className="fade-up rounded-xl border border-card-border bg-background/40 p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="flex items-center gap-2">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${p.side === "LONG" ? "bg-success/15 text-success" : "bg-danger/15 text-danger"}`}>{p.side === "LONG" ? "Long" : "Short"} {p.leverage}x</span>
                            <strong className="text-foreground">BTCUSDT</strong>
                            <span className="text-muted">{new Date(p.createdAt).toLocaleString()}</span>
                          </span>
                          <span className={`text-sm font-bold ${signed(p.unrealizedPnlUsd)}`}>{pnlStr(p.unrealizedPnlUsd)} <span className="text-xs">({p.roePct === null ? "—" : `${p.roePct >= 0 ? "+" : ""}${p.roePct.toFixed(2)}%`})</span></span>
                        </div>
                        <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-muted sm:grid-cols-4">
                          <span>Size <strong className="block text-foreground">{p.qtyBtc.toFixed(5)} BTC</strong></span>
                          <span>Entry <strong className="block text-foreground">{usd(p.entryPrice)}</strong></span>
                          <span>Mark <strong className="block text-foreground">{usd(p.markPrice)}</strong></span>
                          <span>Liq. price <strong className="block text-amber-500">{usd(p.liquidationPrice)}</strong></span>
                          <span>Margin <strong className="block text-foreground">{usd(p.marginUsd)}</strong></span>
                          <span>TP <strong className="block text-success">{p.takeProfit ? usd(p.takeProfit) : "—"}</strong></span>
                          <span>SL <strong className="block text-danger">{p.stopLoss ? usd(p.stopLoss) : "—"}</strong></span>
                          <span>Realized (incl. fees) <strong className="block text-foreground">{pnlStr(p.realizedPnlUsd)}</strong></span>
                        </div>
                        {editing?.id === p._id ? (
                          <div className="mt-3 grid grid-cols-[1fr_1fr_auto_auto] items-end gap-2">
                            <label className="text-[11px] text-muted">Take-profit<input value={editing.tp} onChange={(e) => setEditing({ ...editing, tp: e.target.value })} inputMode="decimal" placeholder="none" className={inputCls} /></label>
                            <label className="text-[11px] text-muted">Stop-loss<input value={editing.sl} onChange={(e) => setEditing({ ...editing, sl: e.target.value })} inputMode="decimal" placeholder="none" className={inputCls} /></label>
                            <button type="button" disabled={busy} onClick={async () => { if (await post({ action: "futuresTpsl", positionId: p._id, takeProfit: editing.tp ? Number(editing.tp) : null, stopLoss: editing.sl ? Number(editing.sl) : null })) setEditing(null); }} className="rounded-lg bg-primary px-3 py-2 text-xs font-bold text-white">Save</button>
                            <button type="button" onClick={() => setEditing(null)} className="rounded-lg border border-card-border px-3 py-2 text-xs text-muted">Cancel</button>
                          </div>
                        ) : (
                          <div className="mt-3 flex flex-wrap gap-2">
                            <button type="button" onClick={() => setEditing({ id: p._id, tp: p.takeProfit ? String(p.takeProfit) : "", sl: p.stopLoss ? String(p.stopLoss) : "" })} className="inline-flex items-center gap-1 rounded border border-card-border px-2 py-1 text-[11px] text-muted transition-colors hover:border-primary hover:text-foreground"><Pencil className="h-3 w-3" /> TP/SL</button>
                            <button type="button" disabled={busy} onClick={() => void closePos(p, 0.5)} className="rounded border border-card-border px-2 py-1 text-[11px] text-muted transition-colors hover:border-danger hover:text-danger">Close 50%</button>
                            <button type="button" disabled={busy} onClick={() => void closePos(p)} className="rounded border border-danger/50 bg-danger/10 px-2 py-1 text-[11px] font-bold text-danger transition-colors hover:bg-danger hover:text-white">Market close</button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                ))}
                {futTab === "open" && (futOrders.length === 0 ? (
                  <p className="text-xs text-muted">No open futures orders. A limit long below (or short above) the mark price waits here until the market reaches it.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[560px] whitespace-nowrap text-left text-xs">
                      <thead className="text-[10px] uppercase text-muted"><tr><th className="py-1.5">Placed</th><th>Side</th><th className="text-right">Price</th><th className="text-right">Size</th><th className="text-right">Margin</th><th className="text-right">TP / SL</th><th /></tr></thead>
                      <tbody>
                        {futOrders.map((o) => (
                          <tr key={o._id} className="border-t border-card-border/60">
                            <td className="py-1.5 text-muted">{new Date(o.createdAt).toLocaleString()}</td>
                            <td className={`font-bold ${o.side === "BUY" ? "text-success" : "text-danger"}`}>Limit {o.side === "BUY" ? "Long" : "Short"} {o.leverage}x</td>
                            <td className="text-right">{usd(o.price)}</td>
                            <td className="text-right">{o.qtyBtc.toFixed(5)} BTC</td>
                            <td className="text-right">{usd(o.marginUsd)}</td>
                            <td className="text-right text-muted">{o.takeProfit ? usd(o.takeProfit, 0) : "—"} / {o.stopLoss ? usd(o.stopLoss, 0) : "—"}</td>
                            <td className="text-right"><button type="button" disabled={busy} onClick={() => void post({ action: "cancel", orderId: o._id })} className="inline-flex items-center gap-1 rounded border border-card-border px-2 py-0.5 text-[11px] text-muted transition-colors hover:border-danger hover:text-danger"><X className="h-3 w-3" /> Cancel</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
                {futTab === "history" && ((futures?.history.length || 0) === 0 ? (
                  <p className="text-xs text-muted">No closed positions yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[560px] whitespace-nowrap text-left text-xs">
                      <thead className="text-[10px] uppercase text-muted"><tr><th className="py-1.5">Closed</th><th>Position</th><th className="text-right">Entry</th><th className="text-right">Close</th><th>Reason</th><th className="text-right">Realized P&L</th></tr></thead>
                      <tbody>
                        {futures!.history.map((h) => (
                          <tr key={h._id} className="border-t border-card-border/60">
                            <td className="py-1.5 text-muted">{h.closedAt ? new Date(h.closedAt).toLocaleString() : "—"}</td>
                            <td className={`font-bold ${h.side === "LONG" ? "text-success" : "text-danger"}`}>{h.side === "LONG" ? "Long" : "Short"} {h.leverage}x</td>
                            <td className="text-right">{usd(h.entryPrice)}</td>
                            <td className="text-right">{usd(h.closePrice)}</td>
                            <td className="text-muted">{reasonLabel[h.closeReason || ""] || h.closeReason || "—"}</td>
                            <td className={`text-right font-semibold ${signed(h.realizedPnlUsd)}`}>{pnlStr(h.realizedPnlUsd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
                {futTab === "trades" && (futTrades.length === 0 ? (
                  <p className="text-xs text-muted">No futures trades yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[560px] whitespace-nowrap text-left text-xs">
                      <thead className="text-[10px] uppercase text-muted"><tr><th className="py-1.5">Time</th><th>Action</th><th className="text-right">BTC</th><th className="text-right">Price</th><th className="text-right">Fee</th><th className="text-right">Realized P&L</th></tr></thead>
                      <tbody>
                        {futTrades.map((t) => (
                          <tr key={t._id} className="border-t border-card-border/60">
                            <td className="py-1.5 text-muted">{new Date(t.createdAt).toLocaleString()}</td>
                            <td className={t.positionSide === "LONG" ? "text-success" : "text-danger"}>{t.action === "OPEN" ? "Open" : "Close"} {t.positionSide === "LONG" ? "Long" : "Short"} {t.leverage}x{t.closeReason && t.closeReason !== "MANUAL" ? ` · ${reasonLabel[t.closeReason] || t.closeReason}` : ""}</td>
                            <td className="text-right">{t.btcQty.toFixed(5)}</td>
                            <td className="text-right">{usd(t.priceUsd)}</td>
                            <td className="text-right text-muted">{usd(t.feeUsd)}</td>
                            <td className={`text-right ${signed(t.realizedPnlUsd)}`}>{pnlStr(t.realizedPnlUsd)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      <p className="flex items-center gap-1.5 text-[11px] text-muted">
        <Wallet className="h-3.5 w-3.5" /> Ready for an exchange account? Practise with test funds on the <Link href="/dashboard/exchange" className="text-primary hover:underline">Exchange Account</Link> page. Simulated fills ignore slippage, funding fees and order-book depth, and are not financial advice.
      </p>
    </div>
  );
}
