"use client";
import { confirmDialog } from "@/components/ui/ConfirmDialog";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import toast from "react-hot-toast";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import AppLoader from "@/components/ui/AppLoader";

type Env = "testnet" | "live";
type Connection = {
  id: string;
  environment: Env;
  label: string;
  apiKeyHint: string;
  canTrade: boolean;
  ipRestricted: boolean | null;
  status: "active" | "error";
  lastError: string;
};
type Balance = { asset: string; free: number; locked: number };
type OrderRow = {
  orderId: number;
  symbol: string;
  side: "BUY" | "SELL";
  type: string;
  status: string;
  price: number | null;
  stopPrice?: number | null;
  orderListId?: number | null;
  origQty: number;
  executedQty: number;
  cummulativeQuoteQty: number;
  avgPrice: number | null;
  time: number | null;
  placedViaFinTrack?: boolean;
  signal?: { predictedDirection?: string; estimatedPriceChangePct?: string } | null;
};
type Preview = {
  environment: Env;
  symbol: string;
  side: "BUY" | "SELL";
  type: "MARKET" | "LIMIT";
  quantity: string | null;
  quoteOrderQty: string | null;
  price: string | null;
  marketPrice: number;
  estimatedNotional: number;
  quoteAsset: string;
  baseAsset: string;
};
type Pnl = {
  markPrice: number; baseAsset: string; quoteAsset: string; trackedQty: number; avgCost: number | null; costBasis: number;
  realizedPnl: number; unrealizedPnl: number | null; unrealizedPct: number | null; feesQuote: number; untrackedSellQty: number;
  trades: Array<{ time: number; isBuyer: boolean; price: number; qty: number; quoteQty: number; realizedPnl: number | null }>;
};
type Signal = { title: string; predictedDirection: string; estimatedPriceChangePct: string; impact?: string } | null;

const SYMBOLS = ["BTCUSDT", "BTCUSDC", "BTCFDUSD"] as const;

async function api<T = any>(url: string, init?: RequestInit): Promise<{ ok: boolean; data: T & { error?: string; message?: string } }> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
  const data = await res.json().catch(() => ({ error: "Unexpected server response" }));
  return { ok: res.ok, data };
}

const fmt = (n: number | null | undefined, d = 2) =>
  n === null || n === undefined || !Number.isFinite(n) ? "—" : n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });

export default function ExchangeTradingPage() {
  const [loading, setLoading] = useState(true);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [config, setConfig] = useState<{ encryptionReady: boolean; liveTradingEnabled: boolean; maxOrderUsd: Record<Env, number> } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  // connect form
  const [formEnv, setFormEnv] = useState<Env>("testnet");
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [showConnect, setShowConnect] = useState(false);

  // market + account
  const [symbol, setSymbol] = useState<(typeof SYMBOLS)[number]>("BTCUSDT");
  const [ticker, setTicker] = useState<{ price: number; changePct24h: number | null; high24h: number | null; low24h: number | null } | null>(null);
  const [rules, setRules] = useState<{ minNotional: number; stepSize: string; tickSize: string; baseAsset: string; quoteAsset: string } | null>(null);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [openOrders, setOpenOrders] = useState<OrderRow[]>([]);
  const [history, setHistory] = useState<OrderRow[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  // order ticket
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [orderType, setOrderType] = useState<"MARKET" | "LIMIT">("MARKET");
  const [amount, setAmount] = useState("");
  const [amountUnit, setAmountUnit] = useState<"quote" | "base">("quote");
  const [limitPrice, setLimitPrice] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [signal, setSignal] = useState<Signal>(null);
  const [placing, setPlacing] = useState(false);
  const [cancelling, setCancelling] = useState<number | null>(null);
  const [pnl, setPnl] = useState<Pnl | null>(null);
  const [protQty, setProtQty] = useState("");
  const [protTp, setProtTp] = useState("");
  const [protSl, setProtSl] = useState("");
  const [protecting, setProtecting] = useState(false);

  const active = useMemo(() => connections.find((c) => c.id === activeId) || null, [connections, activeId]);
  const env: Env = active?.environment || formEnv;

  const loadConnections = useCallback(async () => {
    const { ok, data } = await api<{ connections: Connection[]; config: any }>("/api/exchange/connections");
    if (ok) {
      setConnections(data.connections);
      setConfig(data.config);
      setActiveId((cur) => (cur && data.connections.some((c) => c.id === cur) ? cur : data.connections[0]?.id || null));
      if (!data.connections.length) setShowConnect(true);
    } else {
      toast.error(data.error || "Could not load exchange connections");
    }
    setLoading(false);
  }, []);

  const loadMarket = useCallback(async () => {
    const { ok, data } = await api(`/api/exchange/market?environment=${env}&symbol=${symbol}`);
    if (ok) {
      setTicker(data.ticker);
      setRules(data.rules);
    }
  }, [env, symbol]);

  const loadAccount = useCallback(async () => {
    if (!active) return;
    setRefreshing(true);
    const [acc, ord, pl] = await Promise.all([
      api(`/api/exchange/account?connectionId=${active.id}`),
      api(`/api/exchange/orders?connectionId=${active.id}&symbol=${symbol}`),
      api<Pnl>(`/api/exchange/pnl?connectionId=${active.id}&symbol=${symbol}`),
    ]);
    setPnl(pl.ok ? (pl.data as Pnl) : null);
    if (acc.ok) {
      setBalances(acc.data.balances);
      setAccountError(null);
    } else {
      setAccountError(acc.data.error || "Could not load balances");
    }
    if (ord.ok) {
      setOpenOrders(ord.data.openOrders);
      setHistory(ord.data.history);
    }
    setRefreshing(false);
  }, [active, symbol]);

  useEffect(() => {
    void loadConnections();
  }, [loadConnections]);

  useEffect(() => {
    void loadMarket();
    const t = setInterval(() => void loadMarket(), 10000);
    return () => clearInterval(t);
  }, [loadMarket]);

  useEffect(() => {
    void loadAccount();
  }, [loadAccount]);

  const handleConnect = async () => {
    setConnecting(true);
    const { ok, data } = await api<any>("/api/exchange/connections", {
      method: "POST",
      body: JSON.stringify({ environment: formEnv, apiKey, apiSecret }),
    });
    setConnecting(false);
    if (!ok) {
      toast.error(data.error || "Connection failed");
      return;
    }
    toast.success(data.message || "Connected");
    (data.warnings || []).forEach((w: string) => toast(w, { icon: "⚠️" }));
    setApiKey("");
    setApiSecret("");
    setShowConnect(false);
    await loadConnections();
    setActiveId(data.connection.id);
  };

  const handleDisconnect = async (c: Connection) => {
    if (!(await confirmDialog({ title: `Disconnect ${c.label}?`, message: `The stored keys (…${c.apiKeyHint}) will be deleted from FinTrack.`, confirmLabel: "Disconnect", tone: "danger" }))) return;
    const { ok, data } = await api(`/api/exchange/connections?id=${c.id}`, { method: "DELETE" });
    if (ok) {
      toast.success(data.message || "Disconnected");
      setBalances([]);
      setOpenOrders([]);
      setHistory([]);
      await loadConnections();
    } else toast.error(data.error || "Could not disconnect");
  };

  const orderBody = () => ({
    connectionId: active?.id,
    symbol,
    side,
    type: orderType,
    amount: Number(amount),
    amountUnit,
    price: orderType === "LIMIT" ? Number(limitPrice) : undefined,
  });

  const handlePreview = async () => {
    if (!active) return;
    setPreviewing(true);
    const { ok, data } = await api<any>("/api/exchange/orders", { method: "POST", body: JSON.stringify({ ...orderBody(), preview: true }) });
    setPreviewing(false);
    if (!ok) {
      toast.error(data.error || "Order is not valid");
      return;
    }
    setPreview(data.preview);
    setSignal(data.signal || null);
  };

  const handlePlace = async () => {
    setPlacing(true);
    const { ok, data } = await api<any>("/api/exchange/orders", { method: "POST", body: JSON.stringify({ ...orderBody(), confirm: true }) });
    setPlacing(false);
    if (!ok) {
      toast.error(data.error || "Order rejected");
      return;
    }
    toast.success(data.message || "Order placed");
    setPreview(null);
    setAmount("");
    await loadAccount();
  };

  const handleCancel = async (o: OrderRow) => {
    if (!active) return;
    setCancelling(o.orderId);
    const { ok, data } = await api(`/api/exchange/orders?connectionId=${active.id}&symbol=${o.symbol}&orderId=${o.orderId}`, { method: "DELETE" });
    setCancelling(null);
    if (ok) toast.success(data.message || "Cancelled");
    else toast.error(data.error || "Cancel failed");
    await loadAccount();
  };

  const handleProtect = async () => {
    if (!active) return;
    const q = Number(protQty);
    const tpN = protTp ? Number(protTp) : null;
    const slN = protSl ? Number(protSl) : null;
    if (!(q > 0) || (!tpN && !slN)) return toast.error("Enter the BTC amount and a take-profit and/or stop-loss price.");
    const ok = await confirmDialog({
      title: `Set TP/SL on ${active.environment === "testnet" ? "Testnet" : "LIVE"} account?`,
      message: `Sell ${q} BTC ${tpN ? `at ${tpN} (take-profit)` : ""}${tpN && slN ? " or " : ""}${slN ? `if the price falls to ${slN} (stop-loss)` : ""}. ${tpN && slN ? "When one fills, Binance cancels the other." : ""}`,
      confirmLabel: "Place TP/SL",
      tone: active.environment === "live" ? "danger" : "default",
    });
    if (!ok) return;
    setProtecting(true);
    const { ok: done, data } = await api(`/api/exchange/protect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connectionId: active.id, symbol, quantity: q, takeProfit: tpN, stopLoss: slN, confirm: true }),
    });
    setProtecting(false);
    if (done) {
      toast.success(data.message || "TP/SL placed");
      setProtTp("");
      setProtSl("");
    } else toast.error(data.error || "Could not place TP/SL");
    await loadAccount();
  };

  const quoteAsset = rules?.quoteAsset || symbol.replace("BTC", "");
  const baseBal = balances.find((b) => b.asset === "BTC");
  const quoteBal = balances.find((b) => b.asset === quoteAsset);
  const liveBlocked = active?.environment === "live" && !config?.liveTradingEnabled;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24 text-muted">
        <span className="mr-3"><AppLoader inline size="sm" label="Loading" /></span> Loading exchange accounts…
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-col gap-4 rounded-2xl border border-primary/20 bg-gradient-to-r from-primary/10 via-card to-card p-5 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-yellow-400 to-orange-500 text-white shadow-lg">
            <Link2 className="h-6 w-6" />
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">FinTrack · Exchange account</p>
            <h1 className="text-xl font-bold text-foreground md:text-2xl">Trade BTC on Binance from FinTrack</h1>
            <p className="text-sm text-muted">Connect a trade-only API key, see balances, and place market or limit orders.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/dashboard/trade" className="inline-flex items-center gap-1.5 rounded-xl border border-card-border px-3 py-2 text-xs font-semibold text-foreground hover:bg-background">
            <ArrowLeftRight className="h-3.5 w-3.5" /> Wallet swaps (THORChain)
          </Link>
          <button type="button" onClick={() => setShowConnect((v) => !v)} className="inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-xs font-semibold text-white hover:bg-primary-hover">
            <KeyRound className="h-3.5 w-3.5" /> {showConnect ? "Hide connect form" : "Connect account"}
          </button>
        </div>
      </header>

      {config && !config.encryptionReady && (
        <div className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          The server is missing EXCHANGE_ENCRYPTION_KEY, so exchange accounts cannot be connected yet.
        </div>
      )}

      {showConnect && (
        <section className="grid gap-5 rounded-2xl border border-card-border bg-card p-5 lg:grid-cols-[1fr_1fr]">
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-foreground">Connect Binance</h2>
            <div className="inline-flex rounded-lg border border-card-border p-0.5 text-xs font-semibold">
              {(["testnet", "live"] as Env[]).map((e) => (
                <button key={e} type="button" onClick={() => setFormEnv(e)} className={`rounded-md px-3 py-1.5 ${formEnv === e ? "bg-primary text-white" : "text-muted hover:text-foreground"}`}>
                  {e === "testnet" ? "Testnet (practice funds)" : "Live (real funds)"}
                </button>
              ))}
            </div>
            <input value={apiKey} onChange={(e) => setApiKey(e.target.value.trim())} placeholder="API Key" autoComplete="off" spellCheck={false} className="w-full rounded-lg border border-card-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:border-primary focus:outline-none" />
            <input value={apiSecret} onChange={(e) => setApiSecret(e.target.value.trim())} placeholder="Secret Key" type="password" autoComplete="new-password" spellCheck={false} className="w-full rounded-lg border border-card-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:border-primary focus:outline-none" />
            <button type="button" disabled={connecting || !apiKey || !apiSecret || config?.encryptionReady === false} onClick={() => void handleConnect()} className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary py-2.5 text-xs font-bold text-white hover:bg-primary-hover disabled:opacity-50">
              {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              Verify with Binance & connect
            </button>
            <p className="text-[11px] leading-5 text-muted">
              Keys are checked with Binance, then stored encrypted (AES-256-GCM). FinTrack refuses keys that can withdraw funds and never shows your secret again.
            </p>
          </div>
          <div className="rounded-xl border border-card-border bg-background/60 p-4 text-xs leading-6 text-muted">
            {formEnv === "testnet" ? (
              <ol className="list-decimal space-y-1 pl-4">
                <li>
                  Open{" "}
                  <a href="https://testnet.binance.vision/" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                    testnet.binance.vision <ExternalLink className="inline h-3 w-3" />
                  </a>{" "}
                  and log in with GitHub.
                </li>
                <li>Click <strong className="text-foreground">Generate HMAC_SHA256 Key</strong>, give it a name.</li>
                <li>Copy the API Key and Secret Key here. The testnet account comes with free test balances.</li>
              </ol>
            ) : (
              <ol className="list-decimal space-y-1 pl-4">
                <li>
                  Binance →{" "}
                  <a href="https://www.binance.com/en/my/settings/api-management" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                    API Management <ExternalLink className="inline h-3 w-3" />
                  </a>{" "}
                  → Create API → System generated.
                </li>
                <li>Edit restrictions: enable <strong className="text-foreground">Reading</strong> and <strong className="text-foreground">Spot & Margin Trading</strong>. Leave <strong className="text-danger">Withdrawals OFF</strong>.</li>
                <li>Recommended: restrict access to trusted IPs.</li>
                <li>Real-money orders also need the operator switch FINTRACK_ENABLE_LIVE_EXCHANGE_TRADING. Per-order limit: {config?.maxOrderUsd.live ?? 100} USD.</li>
              </ol>
            )}
          </div>
        </section>
      )}

      {connections.length > 0 && (
        <section className="flex flex-wrap gap-3">
          {connections.map((c) => (
            <div key={c.id} className={`flex items-center gap-3 rounded-xl border px-3 py-2 text-xs ${c.id === activeId ? "border-primary bg-primary/5" : "border-card-border bg-card"}`}>
              <button type="button" onClick={() => setActiveId(c.id)} className="flex items-center gap-2 text-left">
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${c.environment === "live" ? "bg-danger/15 text-danger" : "bg-success/15 text-success"}`}>{c.environment}</span>
                <span className="font-semibold text-foreground">{c.label}</span>
                <span className="font-mono text-muted">…{c.apiKeyHint}</span>
                {c.canTrade ? <CheckCircle2 className="h-3.5 w-3.5 text-success" /> : <span className="text-amber-500">read-only</span>}
              </button>
              <button type="button" title="Disconnect" onClick={() => void handleDisconnect(c)} className="text-muted hover:text-danger">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </section>
      )}

      <section className="grid gap-6 lg:grid-cols-[1.1fr_0.9fr]">
        <div className="space-y-6">
          <div className="rounded-2xl border border-card-border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <select value={symbol} onChange={(e) => setSymbol(e.target.value as (typeof SYMBOLS)[number])} className="rounded-lg border border-card-border bg-background px-2 py-1.5 text-sm font-bold text-foreground">
                  {SYMBOLS.map((s) => (
                    <option key={s} value={s}>
                      {s.replace("BTC", "BTC/")}
                    </option>
                  ))}
                </select>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${env === "live" ? "bg-danger/15 text-danger" : "bg-success/15 text-success"}`}>Binance {env}</span>
              </div>
              <button type="button" onClick={() => { void loadMarket(); void loadAccount(); }} className="inline-flex items-center gap-1 text-xs text-muted hover:text-foreground">
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} /> Refresh
              </button>
            </div>
            <div className="mt-4 flex flex-wrap items-end gap-6">
              <div>
                <p className="text-3xl font-bold text-foreground">{fmt(ticker?.price)}</p>
                <p className="text-xs text-muted">{quoteAsset} · last price</p>
              </div>
              {ticker?.changePct24h !== null && ticker?.changePct24h !== undefined && (
                <p className={`inline-flex items-center gap-1 text-sm font-semibold ${ticker.changePct24h >= 0 ? "text-success" : "text-danger"}`}>
                  {ticker.changePct24h >= 0 ? <TrendingUp className="h-4 w-4" /> : <TrendingDown className="h-4 w-4" />}
                  {ticker.changePct24h.toFixed(2)}% 24h
                </p>
              )}
              <p className="text-xs text-muted">H {fmt(ticker?.high24h)} · L {fmt(ticker?.low24h)}</p>
            </div>
            {env === "testnet" && <p className="mt-2 text-[11px] text-muted">Testnet prices come from Binance&apos;s practice market and can differ from the real BTC price.</p>}
          </div>

          <div className="rounded-2xl border border-card-border bg-card p-5">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-bold text-foreground"><Wallet className="h-4 w-4 text-primary" /> Balances</h2>
            {!active ? (
              <p className="text-xs text-muted">Connect an account to see balances.</p>
            ) : accountError ? (
              <p className="text-xs text-danger">{accountError}</p>
            ) : balances.length === 0 ? (
              <p className="text-xs text-muted">No balances.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {balances.slice(0, 8).map((b) => (
                  <div key={b.asset} className="rounded-lg border border-card-border bg-background/60 p-2.5">
                    <p className="text-[10px] font-bold uppercase text-muted">{b.asset}</p>
                    <p className="text-sm font-semibold text-foreground">{fmt(b.free, b.asset === "BTC" ? 6 : 2)}</p>
                    {b.locked > 0 && <p className="text-[10px] text-muted">locked {fmt(b.locked, b.asset === "BTC" ? 6 : 2)}</p>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {active && (
            <div className="rounded-2xl border border-card-border bg-card p-5">
              <h2 className="mb-3 text-sm font-bold text-foreground">Profit &amp; loss ({symbol})</h2>
              {!pnl ? (
                <p className="text-xs text-muted">PnL appears once the account has trades on {symbol}.</p>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      { l: "Unrealized PnL", v: pnl.unrealizedPnl, sub: pnl.unrealizedPct !== null ? `${pnl.unrealizedPct >= 0 ? "+" : ""}${pnl.unrealizedPct.toFixed(2)}%` : "no tracked holding" },
                      { l: "Realized PnL", v: pnl.realizedPnl, sub: `fees ${fmt(pnl.feesQuote)} ${pnl.quoteAsset}` },
                      { l: "Avg. cost", v: null, raw: pnl.avgCost !== null ? fmt(pnl.avgCost) : "—", sub: `mark ${fmt(pnl.markPrice)}` },
                      { l: "Holding (traded)", v: null, raw: `${fmt(pnl.trackedQty, 6)} ${pnl.baseAsset}`, sub: `cost ${fmt(pnl.costBasis)} ${pnl.quoteAsset}` },
                    ].map((c) => (
                      <div key={c.l} className="rounded-lg border border-card-border bg-background/60 p-2.5">
                        <p className="text-[10px] font-bold uppercase text-muted">{c.l}</p>
                        <p className={`text-sm font-bold ${c.v === null ? "text-foreground" : c.v >= 0 ? "text-success" : "text-danger"}`}>
                          {c.v === null ? c.raw : `${c.v >= 0 ? "+" : ""}${fmt(c.v)} ${pnl.quoteAsset}`}
                        </p>
                        <p className="text-[10px] text-muted">{c.sub}</p>
                      </div>
                    ))}
                  </div>
                  {pnl.untrackedSellQty > 0 && (
                    <p className="mt-2 text-[11px] text-muted">{fmt(pnl.untrackedSellQty, 6)} {pnl.baseAsset} was sold from the starting balance (no purchase price on record), so it is not counted in realized PnL.</p>
                  )}
                  {pnl.trades.length > 0 && (
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full min-w-[480px] whitespace-nowrap text-left text-xs">
                        <thead className="text-[10px] uppercase text-muted"><tr><th className="py-1.5">Fill time</th><th>Side</th><th className="text-right">Qty</th><th className="text-right">Price</th><th className="text-right">Total</th><th className="text-right">Realized PnL</th></tr></thead>
                        <tbody>
                          {pnl.trades.slice(0, 15).map((t, i) => (
                            <tr key={i} className="border-t border-card-border/60">
                              <td className="py-1.5 text-muted">{new Date(t.time).toLocaleString()}</td>
                              <td className={`font-bold ${t.isBuyer ? "text-success" : "text-danger"}`}>{t.isBuyer ? "BUY" : "SELL"}</td>
                              <td className="text-right">{fmt(t.qty, 5)}</td>
                              <td className="text-right">{fmt(t.price)}</td>
                              <td className="text-right">{fmt(t.quoteQty)}</td>
                              <td className={`text-right ${t.realizedPnl === null ? "text-muted" : t.realizedPnl >= 0 ? "text-success" : "text-danger"}`}>{t.realizedPnl === null ? "—" : `${t.realizedPnl >= 0 ? "+" : ""}${fmt(t.realizedPnl)}`}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
              <div className="mt-4 rounded-xl border border-card-border/70 bg-background/40 p-3">
                <p className="text-xs font-bold text-foreground">Take-profit / stop-loss on BTC you hold</p>
                <p className="mt-0.5 text-[11px] text-muted">Places a sell OCO on Binance: one order takes profit above the market, the other stops the loss below it. When one fills, the other is cancelled. Cancel it from Open orders to stop it.</p>
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                  <input value={protQty} onChange={(e) => setProtQty(e.target.value)} inputMode="decimal" placeholder={`BTC (free ${fmt(baseBal?.free ?? 0, 6)})`} className="rounded-lg border border-card-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none" />
                  <input value={protTp} onChange={(e) => setProtTp(e.target.value)} inputMode="decimal" placeholder="Take-profit price" className="rounded-lg border border-card-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none" />
                  <input value={protSl} onChange={(e) => setProtSl(e.target.value)} inputMode="decimal" placeholder="Stop-loss price" className="rounded-lg border border-card-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none" />
                  <button type="button" disabled={protecting || liveBlocked} onClick={() => void handleProtect()} className="rounded-lg bg-primary px-4 py-2 text-xs font-bold text-white transition-all hover:brightness-110 disabled:opacity-50">
                    {protecting ? <Loader2 className="mx-auto h-3.5 w-3.5 animate-spin" /> : "Set TP/SL"}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-card-border bg-card p-5">
            <h2 className="mb-3 text-sm font-bold text-foreground">Open orders</h2>
            {openOrders.length === 0 ? (
              <p className="text-xs text-muted">No open orders for {symbol}.</p>
            ) : (
              <div className="space-y-2">
                {openOrders.map((o) => (
                  <div key={o.orderId} className="flex items-center justify-between rounded-lg border border-card-border bg-background/60 px-3 py-2 text-xs">
                    <span className={`font-bold ${o.side === "BUY" ? "text-success" : "text-danger"}`}>{o.side}</span>
                    <span className="text-foreground">
                      {o.type === "STOP_LOSS_LIMIT" ? "Stop-loss" : o.type === "LIMIT_MAKER" ? "Take-profit" : o.type} {fmt(o.origQty, 5)} BTC
                      {o.stopPrice ? ` · trigger ${fmt(o.stopPrice)}` : ""} @ {fmt(o.price)}
                      {o.orderListId !== null && o.orderListId !== undefined ? <span className="ml-1 rounded bg-primary/10 px-1 text-[10px] font-bold text-primary">OCO</span> : null}
                    </span>
                    {ticker && o.price ? <span className="text-muted">{(((o.stopPrice || o.price) - ticker.price) / ticker.price * 100).toFixed(2)}% away</span> : null}
                    <span className="text-muted">filled {fmt(o.executedQty, 5)}</span>
                    <button type="button" disabled={cancelling === o.orderId} onClick={() => void handleCancel(o)} className="inline-flex items-center gap-1 rounded-md border border-danger/30 px-2 py-1 font-semibold text-danger hover:bg-danger/10 disabled:opacity-50">
                      {cancelling === o.orderId ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />} Cancel
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-card-border bg-card p-5">
            <h2 className="mb-3 text-sm font-bold text-foreground">Order history ({symbol})</h2>
            {history.length === 0 ? (
              <p className="text-xs text-muted">No orders yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-[10px] uppercase text-muted">
                    <tr>
                      <th className="py-1.5">Time</th><th>Side</th><th>Type</th><th>Status</th><th className="text-right">Filled BTC</th><th className="text-right">Avg price</th><th className="text-right">Total</th><th>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.slice(0, 25).map((o) => (
                      <tr key={o.orderId} className="border-t border-card-border/60">
                        <td className="py-1.5 text-muted">{o.time ? new Date(o.time).toLocaleString() : "—"}</td>
                        <td className={`font-bold ${o.side === "BUY" ? "text-success" : "text-danger"}`}>{o.side}</td>
                        <td>{o.type}</td>
                        <td>{o.status}</td>
                        <td className="text-right">{fmt(o.executedQty, 5)}</td>
                        <td className="text-right">{fmt(o.avgPrice ?? o.price)}</td>
                        <td className="text-right">{fmt(o.cummulativeQuoteQty)}</td>
                        <td className="text-muted">{o.placedViaFinTrack ? `FinTrack${o.signal?.predictedDirection ? ` · signal ${o.signal.predictedDirection}` : ""}` : "Binance"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <aside className="h-fit space-y-4 rounded-2xl border border-card-border bg-card p-5 lg:sticky lg:top-4">
          <h2 className="text-sm font-bold text-foreground">Place order</h2>
          {!active ? (
            <p className="text-xs text-muted">Connect a Binance account first.</p>
          ) : (
            <>
              {liveBlocked && (
                <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-500">
                  Live trading is switched off by the operator. Balances are visible; orders need FINTRACK_ENABLE_LIVE_EXCHANGE_TRADING=true.
                </p>
              )}
              {!active.canTrade && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-500">This key is read-only (no Spot trading permission).</p>}
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-card-border p-0.5 text-xs font-bold">
                {(["BUY", "SELL"] as const).map((s) => (
                  <button key={s} type="button" onClick={() => { setSide(s); setAmountUnit(s === "BUY" ? "quote" : "base"); }} className={`rounded-md py-2 ${side === s ? (s === "BUY" ? "bg-success text-white" : "bg-danger text-white") : "text-muted"}`}>
                    {s === "BUY" ? "Buy BTC" : "Sell BTC"}
                  </button>
                ))}
              </div>
              <div className="flex gap-2 text-xs">
                {(["MARKET", "LIMIT"] as const).map((t) => (
                  <button key={t} type="button" onClick={() => { setOrderType(t); if (t === "LIMIT" && ticker) setLimitPrice(ticker.price.toFixed(2)); }} className={`rounded-md border px-3 py-1.5 font-semibold ${orderType === t ? "border-primary text-primary" : "border-card-border text-muted"}`}>
                    {t === "MARKET" ? "Market" : "Limit"}
                  </button>
                ))}
              </div>
              {orderType === "LIMIT" && (
                <label className="block text-[11px] text-muted">
                  Limit price ({quoteAsset})
                  <input value={limitPrice} onChange={(e) => setLimitPrice(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
                </label>
              )}
              <label className="block text-[11px] text-muted">
                Amount
                <div className="mt-1 flex">
                  <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder={amountUnit === "quote" ? "e.g. 50" : "e.g. 0.001"} className="w-full rounded-l-lg border border-card-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none" />
                  <button type="button" onClick={() => setAmountUnit((u) => (u === "quote" ? "base" : "quote"))} className="rounded-r-lg border border-l-0 border-card-border px-3 text-xs font-bold text-foreground hover:bg-background">
                    {amountUnit === "quote" ? quoteAsset : "BTC"}
                  </button>
                </div>
              </label>
              <p className="text-[11px] text-muted">
                Available: {side === "BUY" ? `${fmt(quoteBal?.free)} ${quoteAsset}` : `${fmt(baseBal?.free, 6)} BTC`} · min order {rules?.minNotional ?? "—"} {quoteAsset} · max {config?.maxOrderUsd[env] ?? "—"} {quoteAsset}
              </p>
              <button type="button" disabled={previewing || !amount || liveBlocked || !active.canTrade} onClick={() => void handlePreview()} className={`inline-flex w-full items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-bold text-white disabled:opacity-50 ${side === "BUY" ? "bg-success hover:opacity-90" : "bg-danger hover:opacity-90"}`}>
                {previewing && <Loader2 className="h-4 w-4 animate-spin" />} Review {side === "BUY" ? "buy" : "sell"} order
              </button>
              <p className="text-[10px] leading-4 text-muted">FinTrack predictions are probabilistic, not financial advice. Orders execute on Binance under your account.</p>
            </>
          )}
        </aside>
      </section>

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-card-border bg-card p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-foreground">Confirm {preview.side.toLowerCase()} order</h3>
              <button type="button" onClick={() => setPreview(null)} className="text-muted hover:text-foreground"><X className="h-4 w-4" /></button>
            </div>
            {preview.environment === "live" && (
              <p className="rounded-lg border border-danger/30 bg-danger/10 p-2.5 text-xs font-semibold text-danger">LIVE order — this uses real funds on your Binance account.</p>
            )}
            <dl className="grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-muted">Pair</dt><dd className="text-right font-semibold text-foreground">{preview.symbol}</dd>
              <dt className="text-muted">Side / type</dt><dd className={`text-right font-bold ${preview.side === "BUY" ? "text-success" : "text-danger"}`}>{preview.side} · {preview.type}</dd>
              {preview.quantity && (<><dt className="text-muted">Quantity</dt><dd className="text-right text-foreground">{preview.quantity} {preview.baseAsset}</dd></>)}
              {preview.quoteOrderQty && (<><dt className="text-muted">Spend</dt><dd className="text-right text-foreground">{preview.quoteOrderQty} {preview.quoteAsset}</dd></>)}
              {preview.price && (<><dt className="text-muted">Limit price</dt><dd className="text-right text-foreground">{preview.price}</dd></>)}
              <dt className="text-muted">Market price</dt><dd className="text-right text-foreground">{fmt(preview.marketPrice)}</dd>
              <dt className="text-muted">Est. value</dt><dd className="text-right font-semibold text-foreground">≈ {fmt(preview.estimatedNotional)} {preview.quoteAsset}</dd>
            </dl>
            {signal && (
              <div className="rounded-lg border border-card-border bg-background/60 p-3 text-xs">
                <p className="font-semibold text-foreground">Latest FinTrack signal</p>
                <p className="mt-1 text-muted">{signal.title}</p>
                <p className={`mt-1 font-bold ${signal.predictedDirection === "BULLISH" ? "text-success" : signal.predictedDirection === "BEARISH" ? "text-danger" : "text-muted"}`}>
                  {signal.predictedDirection} {signal.estimatedPriceChangePct} (3h model estimate)
                </p>
              </div>
            )}
            <p className="text-[11px] text-muted">Binance validated this order (test endpoint). Market orders fill at the best available price; fees are charged by Binance.</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setPreview(null)} className="flex-1 rounded-lg border border-card-border py-2.5 text-sm font-semibold text-foreground hover:bg-background">Cancel</button>
              <button type="button" disabled={placing} onClick={() => void handlePlace()} className={`flex flex-1 items-center justify-center gap-2 rounded-lg py-2.5 text-sm font-bold text-white disabled:opacity-50 ${preview.side === "BUY" ? "bg-success" : "bg-danger"}`}>
                {placing && <Loader2 className="h-4 w-4 animate-spin" />} Place order
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
