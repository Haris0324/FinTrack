/**
 * Minimal, server-only Binance Spot REST client used by FinTrack's
 * "Exchange account" trading feature.
 *
 *   testnet → https://testnet.binance.vision   (free fake funds; keys from testnet.binance.vision)
 *   live    → https://api.binance.com          (real funds; override with BINANCE_LIVE_API_BASE)
 *
 * Signed requests use HMAC-SHA256 over the query string, as documented at
 * https://developers.binance.com/docs/binance-spot-api-docs/rest-api/request-security
 */
import crypto from 'crypto';

export type ExchangeEnvironment = 'testnet' | 'live';

export const SUPPORTED_SYMBOLS = ['BTCUSDT', 'BTCUSDC', 'BTCFDUSD'] as const;
export type SupportedSymbol = (typeof SUPPORTED_SYMBOLS)[number];

export function isSupportedSymbol(s: unknown): s is SupportedSymbol {
  return typeof s === 'string' && (SUPPORTED_SYMBOLS as readonly string[]).includes(s);
}

export function baseUrl(env: ExchangeEnvironment): string {
  if (env === 'testnet') {
    return (process.env.BINANCE_TESTNET_API_BASE || 'https://testnet.binance.vision').replace(/\/+$/, '');
  }
  return (process.env.BINANCE_LIVE_API_BASE || 'https://api.binance.com').replace(/\/+$/, '');
}

export class BinanceError extends Error {
  status: number;
  code: number | null;
  constructor(status: number, code: number | null, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Turn Binance errors into messages a user can act on. */
export function explainBinanceError(err: unknown): { status: number; error: string; code?: number | null } {
  if (err instanceof BinanceError) {
    if (err.status === 451 || err.status === 403) {
      return {
        status: 451,
        code: err.code,
        error:
          'Binance refused the request from this server location (HTTP ' +
          err.status +
          '). Binance blocks some regions, including US data centres. FinTrack now runs its server functions in Frankfurt (vercel.json "regions": ["fra1"]); redeploy if this persists, or set BINANCE_LIVE_API_BASE / BINANCE_TESTNET_API_BASE to a reachable endpoint.',
      };
    }
    const known: Record<number, string> = {
      [-2014]: 'API key format is invalid.',
      [-2015]: 'Invalid API key, IP restriction, or missing permission. Check the key, its IP whitelist and that Spot trading is enabled.',
      [-1022]: 'Signature check failed — the API secret is wrong.',
      [-1021]: 'Request timestamp is outside the allowed window. Please retry.',
      [-2010]: 'Order rejected by Binance: ' + err.message,
      [-2011]: 'Cancel rejected: the order is already filled, cancelled or unknown.',
      [-1013]: 'Order does not meet Binance filters: ' + err.message,
      [-1100]: 'Invalid order parameter: ' + err.message,
      [-1111]: 'Too many decimals for this symbol: ' + err.message,
      [-1003]: 'Binance rate limit reached. Wait a minute and retry.',
    };
    const msg = err.code !== null && known[err.code] ? known[err.code] : `Binance error: ${err.message}`;
    return { status: err.status >= 500 ? 502 : 400, code: err.code, error: msg };
  }
  if (err instanceof Error && /timeout|aborted/i.test(err.message)) {
    return { status: 504, error: 'Binance did not respond in time. Please retry.' };
  }
  return { status: 502, error: 'Could not reach Binance.' };
}

const timeOffset: Record<ExchangeEnvironment, { offset: number; at: number }> = {
  testnet: { offset: 0, at: 0 },
  live: { offset: 0, at: 0 },
};

async function raw(env: ExchangeEnvironment, method: string, path: string, query: string, apiKey?: string) {
  const url = `${baseUrl(env)}${path}${query ? `?${query}` : ''}`;
  const doFetch = () =>
    fetch(url, {
      method,
      headers: apiKey ? { 'X-MBX-APIKEY': apiKey } : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
  let res: Response;
  try {
    res = await doFetch();
  } catch (err) {
    // Retry once on a network failure, but only for reads: a POST/DELETE may
    // already have reached Binance, and repeating an order is never safe.
    if (method !== 'GET') throw err;
    res = await doFetch();
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    throw new BinanceError(res.status, typeof data?.code === 'number' ? data.code : null, data?.msg || `HTTP ${res.status}`);
  }
  return data;
}

function toQuery(params: Record<string, string | number | boolean | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') q.append(k, String(v));
  }
  return q.toString();
}

export function signQuery(query: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(query).digest('hex');
}

async function serverOffset(env: ExchangeEnvironment): Promise<number> {
  const cached = timeOffset[env];
  if (Date.now() - cached.at < 5 * 60 * 1000) return cached.offset;
  try {
    const t0 = Date.now();
    const data = await raw(env, 'GET', '/api/v3/time', '');
    const t1 = Date.now();
    timeOffset[env] = { offset: Number(data.serverTime) - Math.round((t0 + t1) / 2), at: t1 };
  } catch {
    timeOffset[env] = { offset: 0, at: Date.now() };
  }
  return timeOffset[env].offset;
}

export type Credentials = { apiKey: string; apiSecret: string };

export async function publicGet(env: ExchangeEnvironment, path: string, params: Record<string, string | number | undefined> = {}) {
  return raw(env, 'GET', path, toQuery(params));
}

export async function signed(
  env: ExchangeEnvironment,
  creds: Credentials,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  params: Record<string, string | number | boolean | undefined> = {}
) {
  const offset = await serverOffset(env);
  const query = toQuery({ ...params, recvWindow: 5000, timestamp: Date.now() + offset });
  const signature = signQuery(query, creds.apiSecret);
  return raw(env, method, path, `${query}&signature=${signature}`, creds.apiKey);
}

// ------------------------------------------------------------------ market data
export type SymbolRules = {
  symbol: string;
  baseAsset: string;
  quoteAsset: string;
  status: string;
  tickSize: string;
  stepSize: string;
  minQty: string;
  maxQty: string;
  minNotional: number;
  quotePrecision: number;
  orderTypes: string[];
};

const rulesCache = new Map<string, { at: number; rules: SymbolRules }>();

export async function symbolRules(env: ExchangeEnvironment, symbol: SupportedSymbol): Promise<SymbolRules> {
  const key = `${env}:${symbol}`;
  const hit = rulesCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.rules;
  const info = await publicGet(env, '/api/v3/exchangeInfo', { symbol });
  const s = info?.symbols?.[0];
  if (!s) throw new BinanceError(400, -1121, `${symbol} is not available on Binance ${env}`);
  const f = (t: string) => (s.filters || []).find((x: any) => x.filterType === t) || {};
  const notional = f('NOTIONAL').minNotional ?? f('MIN_NOTIONAL').minNotional ?? '0';
  const rules: SymbolRules = {
    symbol: s.symbol,
    baseAsset: s.baseAsset,
    quoteAsset: s.quoteAsset,
    status: s.status,
    tickSize: f('PRICE_FILTER').tickSize || '0.01',
    stepSize: f('LOT_SIZE').stepSize || '0.00001',
    minQty: f('LOT_SIZE').minQty || '0',
    maxQty: f('LOT_SIZE').maxQty || '9000',
    minNotional: Number(notional) || 0,
    quotePrecision: Number(s.quoteAssetPrecision ?? s.quotePrecision ?? 8),
    orderTypes: s.orderTypes || [],
  };
  rulesCache.set(key, { at: Date.now(), rules });
  return rules;
}

function decimals(step: string): number {
  const t = step.replace(/0+$/, '');
  const i = t.indexOf('.');
  return i < 0 ? 0 : t.length - i - 1;
}

/** Floor `value` to a multiple of `step` (Binance LOT_SIZE / PRICE_FILTER) as a plain decimal string. */
export function floorToStep(value: number, step: string): string {
  const d = decimals(step);
  const stepN = Number(step);
  if (!(stepN > 0)) return value.toFixed(d);
  const scaled = Math.floor(value / stepN + 1e-9) * stepN;
  return scaled.toFixed(d);
}

export async function ticker(env: ExchangeEnvironment, symbol: SupportedSymbol) {
  const [price, day] = await Promise.all([
    publicGet(env, '/api/v3/ticker/price', { symbol }),
    publicGet(env, '/api/v3/ticker/24hr', { symbol }).catch(() => null),
  ]);
  return {
    symbol,
    price: Number(price.price),
    changePct24h: day ? Number(day.priceChangePercent) : null,
    high24h: day ? Number(day.highPrice) : null,
    low24h: day ? Number(day.lowPrice) : null,
    volume24h: day ? Number(day.volume) : null,
  };
}

// ------------------------------------------------------------------ account
export async function accountInfo(env: ExchangeEnvironment, creds: Credentials) {
  const acc = await signed(env, creds, 'GET', '/api/v3/account', { omitZeroBalances: true });
  const balances = (acc.balances || [])
    .map((b: any) => ({ asset: b.asset, free: Number(b.free), locked: Number(b.locked) }))
    .filter((b: any) => b.free > 0 || b.locked > 0);
  return {
    canTrade: Boolean(acc.canTrade),
    canWithdraw: Boolean(acc.canWithdraw),
    accountType: acc.accountType as string,
    permissions: (acc.permissions || []) as string[],
    balances,
  };
}

/**
 * Live keys only: Binance reports whether the key may withdraw. FinTrack refuses
 * keys with withdrawals enabled. Testnet has no such endpoint.
 */
export async function apiKeyRestrictions(env: ExchangeEnvironment, creds: Credentials) {
  if (env !== 'live') return null;
  const r = await signed(env, creds, 'GET', '/sapi/v1/account/apiRestrictions');
  return {
    ipRestrict: Boolean(r.ipRestrict),
    enableWithdrawals: Boolean(r.enableWithdrawals),
    enableSpotAndMarginTrading: Boolean(r.enableSpotAndMarginTrading),
    enableReading: Boolean(r.enableReading),
  };
}

// ------------------------------------------------------------------ orders
export type OrderInput = {
  symbol: SupportedSymbol;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT';
  /** base asset (BTC) amount — LIMIT orders and MARKET SELL */
  quantity?: string;
  /** quote asset amount to spend — MARKET BUY */
  quoteOrderQty?: string;
  price?: string;
  clientOrderId: string;
};

export function orderParams(o: OrderInput) {
  return {
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    timeInForce: o.type === 'LIMIT' ? 'GTC' : undefined,
    quantity: o.quantity,
    quoteOrderQty: o.quoteOrderQty,
    price: o.type === 'LIMIT' ? o.price : undefined,
    newClientOrderId: o.clientOrderId,
    newOrderRespType: 'FULL',
  };
}

export async function testOrder(env: ExchangeEnvironment, creds: Credentials, o: OrderInput) {
  return signed(env, creds, 'POST', '/api/v3/order/test', orderParams(o));
}

export async function placeOrder(env: ExchangeEnvironment, creds: Credentials, o: OrderInput) {
  return signed(env, creds, 'POST', '/api/v3/order', orderParams(o));
}

export async function cancelOrder(env: ExchangeEnvironment, creds: Credentials, symbol: SupportedSymbol, orderId: number) {
  return signed(env, creds, 'DELETE', '/api/v3/order', { symbol, orderId });
}

export async function queryOrder(env: ExchangeEnvironment, creds: Credentials, symbol: SupportedSymbol, orderId: number) {
  return signed(env, creds, 'GET', '/api/v3/order', { symbol, orderId });
}

export async function openOrders(env: ExchangeEnvironment, creds: Credentials, symbol: SupportedSymbol) {
  return signed(env, creds, 'GET', '/api/v3/openOrders', { symbol });
}

export async function recentOrders(env: ExchangeEnvironment, creds: Credentials, symbol: SupportedSymbol, limit = 50) {
  return signed(env, creds, 'GET', '/api/v3/allOrders', { symbol, limit });
}

/** Account trade list (fills) for one symbol, newest last. */
export async function myTrades(env: ExchangeEnvironment, creds: Credentials, symbol: SupportedSymbol, limit = 500) {
  const rows = await signed(env, creds, 'GET', '/api/v3/myTrades', { symbol, limit });
  return (rows || []).map((r: any) => ({
    id: r.id,
    orderId: r.orderId,
    time: Number(r.time),
    isBuyer: Boolean(r.isBuyer),
    price: Number(r.price),
    qty: Number(r.qty),
    quoteQty: Number(r.quoteQty),
    commission: Number(r.commission),
    commissionAsset: String(r.commissionAsset),
  }));
}

/**
 * Protect a holding: SELL OCO = take-profit (LIMIT_MAKER above the market) + stop-loss (STOP_LOSS_LIMIT below).
 * Filling or cancelling one leg cancels the other, like the exchange app's TP/SL. Either leg may be omitted,
 * in which case a single TAKE_PROFIT-style limit sell or a STOP_LOSS_LIMIT sell is placed instead.
 */
export type ProtectInput = {
  symbol: SupportedSymbol;
  quantity: string;
  takeProfit?: string;
  stopPrice?: string;
  stopLimit?: string; // limit price of the stop leg (a little below the stop so it fills in a fast fall)
  clientId: string;
};

export function protectRequest(p: ProtectInput): { path: string; params: Record<string, string> } {
  if (p.takeProfit && p.stopPrice) {
    return {
      path: '/api/v3/orderList/oco',
      params: {
        symbol: p.symbol,
        side: 'SELL',
        quantity: p.quantity,
        aboveType: 'LIMIT_MAKER',
        abovePrice: p.takeProfit,
        belowType: 'STOP_LOSS_LIMIT',
        belowStopPrice: p.stopPrice,
        belowPrice: p.stopLimit || p.stopPrice,
        belowTimeInForce: 'GTC',
        listClientOrderId: p.clientId,
        newOrderRespType: 'FULL',
      },
    };
  }
  if (p.stopPrice) {
    return {
      path: '/api/v3/order',
      params: {
        symbol: p.symbol, side: 'SELL', type: 'STOP_LOSS_LIMIT', quantity: p.quantity, stopPrice: p.stopPrice,
        price: p.stopLimit || p.stopPrice, timeInForce: 'GTC', newClientOrderId: p.clientId, newOrderRespType: 'FULL',
      },
    };
  }
  return {
    path: '/api/v3/order',
    params: { symbol: p.symbol, side: 'SELL', type: 'LIMIT_MAKER', quantity: p.quantity, price: p.takeProfit || '', newClientOrderId: p.clientId, newOrderRespType: 'FULL' },
  };
}

export async function placeProtect(env: ExchangeEnvironment, creds: Credentials, p: ProtectInput) {
  const { path, params } = protectRequest(p);
  return signed(env, creds, 'POST', path, params);
}

export function averageFillPrice(order: any): number | null {
  const qty = Number(order?.executedQty || 0);
  const quote = Number(order?.cummulativeQuoteQty || 0);
  return qty > 0 ? quote / qty : null;
}
