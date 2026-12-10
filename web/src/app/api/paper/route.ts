import { NextResponse, type NextRequest } from 'next/server';
import connectToDatabase from '@/lib/mongoose';
import PaperAccount from '@/models/PaperAccount';
import PaperTrade from '@/models/PaperTrade';
import PaperOrder from '@/models/PaperOrder';
import PaperPosition from '@/models/PaperPosition';
import { getLiveBtcPrice } from '@/lib/btc-price';
import { latestPredictionSignal } from '@/lib/latest-signal';
import { sessionUserId, unauthorized } from '@/lib/user-session';
import { fetchBars } from '@/lib/prediction-verify';
import {
  type Balances,
  type Fill,
  type OpenOrder,
  FEE_RATE,
  MIN_NOTIONAL_USD,
  OrderError,
  cancelOrder,
  fillOpenOrder,
  placeOrder,
  triggerPrice,
} from '@/lib/paper-engine';
import type { Bar } from '@/lib/prediction-scoring';
import {
  type PosSide,
  type Position,
  FUT_MAKER_FEE,
  FUT_TAKER_FEE,
  FuturesError,
  MAX_LEVERAGE,
  checkTriggers,
  closePosition,
  limitIsMarketable,
  limitReached,
  liquidationPrice,
  openPosition,
  roePct,
  unrealizedPnl,
  validateTpSl,
} from '@/lib/paper-futures';

export const dynamic = 'force-dynamic';

const START_USDT = 10000;
const START_BTC = 0.1; // demo accounts start with both assets, like an exchange demo wallet
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const tradeFields = (f: Fill) => ({ side: f.side, btcQty: f.qtyBtc, priceUsd: f.priceUsd, notionalUsd: f.notionalUsd, feeUsd: f.feeUsd, realizedPnlUsd: f.realizedPnlUsd });

async function getAccount(userId: string, price: number | null) {
  const found = await PaperAccount.findOne({ userId });
  if (found) return found;
  const btc = price ? START_BTC : 0;
  return PaperAccount.create({
    userId,
    cashUsd: START_USDT,
    btc,
    costBasisUsd: price ? btc * price : 0,
    startingBalanceUsd: START_USDT + (price ? btc * price : 0),
  });
}

const toBalances = (a: any): Balances => ({
  usdt: a.cashUsd,
  btc: a.btc,
  lockedUsdt: a.lockedUsd || 0,
  lockedBtc: a.lockedBtc || 0,
  costBasisUsd: a.costBasisUsd,
  realizedPnlUsd: a.realizedPnlUsd,
  feesPaidUsd: a.feesPaidUsd,
});
const fromBalances = (b: Balances) => ({
  cashUsd: b.usdt,
  btc: b.btc,
  lockedUsd: Math.max(0, b.lockedUsdt),
  lockedBtc: Math.max(0, b.lockedBtc),
  costBasisUsd: b.costBasisUsd,
  realizedPnlUsd: b.realizedPnlUsd,
  feesPaidUsd: b.feesPaidUsd,
});

/** Write new balances only if nobody changed the account since it was read. */
async function saveBalances(acc: any, b: Balances) {
  const res = await PaperAccount.updateOne({ _id: acc._id, __v: acc.__v }, { $set: fromBalances(b), $inc: { __v: 1 } });
  if (res.modifiedCount !== 1) throw new OrderError('Account changed in another tab — please retry.');
  acc.__v += 1;
  Object.assign(acc, fromBalances(b));
}

function snapshot(acc: any, price: number | null, positions: any[] = []) {
  const btcTotal = acc.btc + (acc.lockedBtc || 0);
  const usdtTotal = acc.cashUsd + (acc.lockedUsd || 0);
  const btcValue = price ? btcTotal * price : null;
  const futMargin = positions.reduce((a, p) => a + p.marginUsd, 0);
  const futPnl = price ? positions.reduce((a, p) => a + unrealizedPnl(p, price), 0) : 0;
  const equity = btcValue !== null ? usdtTotal + btcValue + futMargin + futPnl : null;
  return {
    startingBalanceUsd: round(acc.startingBalanceUsd),
    cashUsd: round(acc.cashUsd),
    lockedUsd: round(acc.lockedUsd || 0),
    btc: round(acc.btc, 8),
    lockedBtc: round(acc.lockedBtc || 0, 8),
    btcTotal: round(btcTotal, 8),
    costBasisUsd: round(acc.costBasisUsd),
    avgEntryPrice: btcTotal > 0 ? round(acc.costBasisUsd / btcTotal) : null,
    btcValueUsd: btcValue !== null ? round(btcValue) : null,
    equityUsd: equity !== null ? round(equity) : null,
    unrealizedPnlUsd: btcValue !== null ? round(btcValue - acc.costBasisUsd) : null,
    realizedPnlUsd: round(acc.realizedPnlUsd),
    feesPaidUsd: round(acc.feesPaidUsd),
    totalReturnPct: equity !== null && acc.startingBalanceUsd ? round(((equity - acc.startingBalanceUsd) / acc.startingBalanceUsd) * 100) : null,
    futuresMarginUsd: round(futMargin),
    futuresUnrealizedPnlUsd: round(futPnl),
    resetCount: acc.resetCount,
  };
}

/** 1-minute bars since `sinceMs` plus the live price as the newest bar. */
async function barsSince(sinceMs: number, livePrice: number | null): Promise<{ bars: Bar[]; source: string }> {
  const startMin = Math.floor(sinceMs / 60000);
  const count = Math.min(1000, Math.floor(Date.now() / 60000) - startMin + 1);
  const got = count > 0 ? await fetchBars(startMin, count).catch(() => null) : null;
  const bars = [...(got?.bars || [])];
  if (livePrice) bars.push({ t: Math.floor(Date.now() / 60000), open: livePrice, high: livePrice, low: livePrice, close: livePrice });
  return { bars, source: got?.source || 'live' };
}

const posOf = (p: any): Position => ({
  side: p.side,
  qtyBtc: p.qtyBtc,
  entryPrice: p.entryPrice,
  leverage: p.leverage,
  marginUsd: p.marginUsd,
  takeProfit: p.takeProfit ?? null,
  stopLoss: p.stopLoss ?? null,
});

/** Close (part of) a futures position, credit the shared USDT wallet and log the trade. */
async function settlePosition(userId: string, acc: any, p: any, price: number, fraction: number, reason: string, source: string, at = new Date()) {
  const res = closePosition(posOf(p), price, fraction, reason === 'TAKE_PROFIT');
  const liquidated = reason === 'LIQUIDATION';
  const returned = liquidated ? 0 : res.returnedUsd; // a liquidated position loses its whole margin
  const realized = liquidated ? -res.marginReleasedUsd : res.realizedPnlUsd;
  const filter: any = { _id: p._id, status: 'OPEN', qtyBtc: p.qtyBtc };
  const update = res.remaining
    ? { $set: { qtyBtc: res.remaining.qtyBtc, marginUsd: res.remaining.marginUsd }, $inc: { realizedPnlUsd: realized, feesPaidUsd: res.feeUsd } }
    : { $set: { status: 'CLOSED', closePrice: price, closeReason: reason, closedAt: at }, $inc: { realizedPnlUsd: realized, feesPaidUsd: res.feeUsd } };
  const claimed = await PaperPosition.updateOne(filter, update);
  if (claimed.modifiedCount !== 1) throw new OrderError('Position changed in another tab — please retry.');
  const b = toBalances(acc);
  await saveBalances(acc, { ...b, usdt: b.usdt + returned, realizedPnlUsd: b.realizedPnlUsd + realized, feesPaidUsd: b.feesPaidUsd + res.feeUsd });
  await PaperTrade.create({
    userId,
    market: 'FUTURES',
    action: 'CLOSE',
    side: p.side === 'LONG' ? 'SELL' : 'BUY',
    positionId: String(p._id),
    positionSide: p.side,
    leverage: p.leverage,
    btcQty: res.qtyBtc,
    priceUsd: price,
    notionalUsd: res.qtyBtc * price,
    feeUsd: res.feeUsd,
    realizedPnlUsd: realized,
    closeReason: reason,
    orderType: reason === 'MANUAL' ? 'MARKET' : reason === 'TAKE_PROFIT' ? 'LIMIT' : 'STOP',
    priceSource: source,
  });
  return { ...res, returnedUsd: returned, realizedPnlUsd: realized };
}

async function createPosition(userId: string, acc: any, pos: Position, costUsd: number, feeUsd: number, fromLockedUsd: number, source: string, orderType: 'MARKET' | 'LIMIT', orderId?: string) {
  const b = toBalances(acc);
  const nb = fromLockedUsd > 0
    ? { ...b, lockedUsdt: b.lockedUsdt - fromLockedUsd, usdt: b.usdt + fromLockedUsd - costUsd }
    : { ...b, usdt: b.usdt - costUsd };
  nb.feesPaidUsd += feeUsd;
  nb.realizedPnlUsd -= feeUsd;
  await saveBalances(acc, nb);
  const doc = await PaperPosition.create({ userId, ...pos, realizedPnlUsd: -feeUsd, feesPaidUsd: feeUsd, lastCheckedAt: new Date() });
  await PaperTrade.create({
    userId,
    market: 'FUTURES',
    action: 'OPEN',
    side: pos.side === 'LONG' ? 'BUY' : 'SELL',
    positionId: String(doc._id),
    positionSide: pos.side,
    leverage: pos.leverage,
    btcQty: pos.qtyBtc,
    priceUsd: pos.entryPrice,
    notionalUsd: pos.qtyBtc * pos.entryPrice,
    feeUsd,
    realizedPnlUsd: -feeUsd,
    orderType,
    orderId: orderId || null,
    priceSource: source,
  });
  return doc;
}

/** Futures: fill resting limit opens, then fire TP / SL / liquidation on open positions, from real prices. */
async function matchFutures(userId: string, acc: any, livePrice: number | null) {
  const [orders, positions] = await Promise.all([
    PaperOrder.find({ userId, status: 'OPEN', market: 'FUTURES' }).sort({ createdAt: 1 }),
    PaperPosition.find({ userId, status: 'OPEN' }).sort({ createdAt: 1 }),
  ]);
  if (!orders.length && !positions.length) return 0;
  const since = Math.min(...[...orders, ...positions].map((x: any) => new Date(x.lastCheckedAt || x.createdAt).getTime()));
  const { bars, source } = await barsSince(since, livePrice);
  let events = 0;
  for (const o of orders as any[]) {
    const from = Math.floor(new Date(o.lastCheckedAt || o.createdAt).getTime() / 60000);
    const side: PosSide = o.side === 'BUY' ? 'LONG' : 'SHORT';
    const hit = bars.find((b) => b.t >= from && limitReached(side, o.price, b.low, b.high));
    if (!hit) {
      await PaperOrder.updateOne({ _id: o._id, status: 'OPEN' }, { $set: { lastCheckedAt: new Date() } });
      continue;
    }
    const claimed = await PaperOrder.updateOne({ _id: o._id, status: 'OPEN' }, { $set: { status: 'FILLED', filledPrice: o.price, filledAt: new Date(hit.t * 60000) } });
    if (claimed.modifiedCount !== 1) continue;
    const fee = o.marginUsd * o.leverage * FUT_MAKER_FEE;
    const pos: Position = { side, qtyBtc: Math.round(((o.marginUsd * o.leverage) / o.price) * 1e8) / 1e8, entryPrice: o.price, leverage: o.leverage, marginUsd: o.marginUsd, takeProfit: o.takeProfit, stopLoss: o.stopLoss };
    const doc: any = await createPosition(userId, acc, pos, o.marginUsd + fee, fee, o.lockedUsdt, source, 'LIMIT', String(o._id));
    doc.lastCheckedAt = new Date(hit.t * 60000);
    await PaperPosition.updateOne({ _id: doc._id }, { $set: { lastCheckedAt: doc.lastCheckedAt } });
    positions.push(doc);
    events++;
  }
  for (const p of positions as any[]) {
    const from = Math.floor(new Date(p.lastCheckedAt || p.createdAt).getTime() / 60000);
    let fired: { reason: string; price: number; t: number } | null = null;
    for (const b of bars) {
      if (b.t < from) continue;
      const t = checkTriggers(posOf(p), b.low, b.high);
      if (t) { fired = { ...t, t: b.t }; break; }
    }
    if (!fired) {
      await PaperPosition.updateOne({ _id: p._id, status: 'OPEN' }, { $set: { lastCheckedAt: new Date() } });
      continue;
    }
    await settlePosition(userId, acc, p, fired.price, 1, fired.reason, source, new Date(fired.t * 60000)).catch(() => null);
    events++;
  }
  return events;
}

/** Fill open limit / stop orders whose price the real market reached since they were last checked. */
async function matchOpenOrders(userId: string, acc: any, livePrice: number | null) {
  const open = await PaperOrder.find({ userId, status: 'OPEN', market: { $ne: 'FUTURES' } }).sort({ createdAt: 1 });
  if (!open.length) return 0;
  const oldest = Math.min(...open.map((o: any) => new Date(o.lastCheckedAt || o.createdAt).getTime()));
  const startMin = Math.floor(oldest / 60000);
  const got = await fetchBars(startMin, Math.min(1000, Math.floor(Date.now() / 60000) - startMin + 1)).catch(() => null);
  const bars = got?.bars || [];
  if (livePrice) bars.push({ t: Math.floor(Date.now() / 60000), open: livePrice, high: livePrice, low: livePrice, close: livePrice });
  let filled = 0;
  for (const o of open as any[]) {
    const since = Math.floor(new Date(o.lastCheckedAt || o.createdAt).getTime() / 60000);
    const hit = bars.filter((b) => b.t >= since).map((b) => ({ b, px: triggerPrice(o, b.low, b.high) })).find((x) => x.px !== null);
    if (!hit || hit.px === null) {
      await PaperOrder.updateOne({ _id: o._id, status: 'OPEN' }, { $set: { lastCheckedAt: new Date() } });
      continue;
    }
    const order: OpenOrder = { id: String(o._id), side: o.side, type: o.type, qtyBtc: o.qtyBtc, price: o.price, lockedUsdt: o.lockedUsdt, lockedBtc: o.lockedBtc };
    const { balances, fill } = fillOpenOrder(toBalances(acc), order, hit.px);
    const claimed = await PaperOrder.updateOne({ _id: o._id, status: 'OPEN' }, { $set: { status: 'FILLED', filledPrice: hit.px, filledAt: new Date(hit.b.t * 60000) } });
    if (claimed.modifiedCount !== 1) continue;
    await saveBalances(acc, balances);
    await PaperTrade.create({ userId, ...tradeFields(fill), orderType: o.type, orderId: String(o._id), priceSource: got?.source || 'live', followedSignal: false });
    filled++;
  }
  return filled;
}

export async function GET() {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  await connectToDatabase();
  const [live, signal] = await Promise.all([getLiveBtcPrice(), latestPredictionSignal()]);
  const acc = await getAccount(userId, live?.price ?? null);
  await matchOpenOrders(userId, acc, live?.price ?? null).catch(() => 0);
  await matchFutures(userId, acc, live?.price ?? null).catch((e) => console.error('futures match', e));
  const [trades, openOrders, positions, closedPositions] = await Promise.all([
    PaperTrade.find({ userId }).sort({ createdAt: -1 }).limit(150).lean(),
    PaperOrder.find({ userId, status: 'OPEN' }).sort({ createdAt: -1 }).lean(),
    PaperPosition.find({ userId, status: 'OPEN' }).sort({ createdAt: -1 }).lean(),
    PaperPosition.find({ userId, status: 'CLOSED' }).sort({ closedAt: -1 }).limit(50).lean(),
  ]);
  const mark = live?.price ?? null;
  const sells = trades.filter((t: any) => t.side === 'SELL' && t.market !== 'FUTURES');
  const followed = sells.filter((t: any) => t.followedSignal);
  const stats = {
    trades: trades.length,
    winningSells: sells.filter((t: any) => t.realizedPnlUsd > 0).length,
    sells: sells.length,
    winRatePct: sells.length ? round((sells.filter((t: any) => t.realizedPnlUsd > 0).length / sells.length) * 100, 1) : null,
    signalTrades: trades.filter((t: any) => t.followedSignal).length,
    signalRealizedPnlUsd: round(followed.reduce((a: number, t: any) => a + (t.realizedPnlUsd || 0), 0)),
  };
  return NextResponse.json(
    {
      success: true,
      price: live?.price ?? null,
      priceSource: live?.source ?? null,
      account: snapshot(acc, live?.price ?? null, positions),
      stats,
      signal,
      feeRatePct: FEE_RATE * 100,
      minOrderUsd: MIN_NOTIONAL_USD,
      openOrders: openOrders.map((o: any) => ({ ...o, _id: String(o._id) })),
      trades: trades.map((t: any) => ({ ...t, _id: String(t._id) })),
      futures: {
        takerFeePct: FUT_TAKER_FEE * 100,
        makerFeePct: FUT_MAKER_FEE * 100,
        maxLeverage: MAX_LEVERAGE,
        positions: positions.map((p: any) => ({
          ...p,
          _id: String(p._id),
          markPrice: mark,
          notionalUsd: mark ? round(p.qtyBtc * mark) : null,
          liquidationPrice: liquidationPrice(p),
          unrealizedPnlUsd: mark ? round(unrealizedPnl(p, mark)) : null,
          roePct: mark ? round(roePct(posOf(p), mark)) : null,
        })),
        history: closedPositions.map((p: any) => ({ ...p, _id: String(p._id) })),
      },
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(req: NextRequest) {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  const body = await req.json().catch(() => ({}));
  await connectToDatabase();

  try {
    if (body?.action === 'reset') {
      const live = await getLiveBtcPrice();
      const btc = live?.price ? START_BTC : 0;
      const start = START_USDT + (live?.price ? btc * live.price : 0);
      await PaperTrade.deleteMany({ userId });
      await PaperOrder.deleteMany({ userId });
      await PaperPosition.deleteMany({ userId });
      await PaperAccount.updateOne(
        { userId },
        { $set: { cashUsd: START_USDT, startingBalanceUsd: start, btc, lockedUsd: 0, lockedBtc: 0, costBasisUsd: live?.price ? btc * live.price : 0, realizedPnlUsd: 0, feesPaidUsd: 0 }, $inc: { resetCount: 1 } },
        { upsert: true }
      );
      return NextResponse.json({ success: true, message: `Demo account reset: ${START_USDT.toLocaleString()} USDT + ${btc} BTC.` });
    }

    if (body?.action === 'cancel') {
      const o: any = await PaperOrder.findOne({ _id: body.orderId, userId, status: 'OPEN' });
      if (!o) return NextResponse.json({ error: 'Order not found or no longer open.' }, { status: 404 });
      const acc = await getAccount(userId, null);
      const claimed = await PaperOrder.updateOne({ _id: o._id, status: 'OPEN' }, { $set: { status: 'CANCELED' } });
      if (claimed.modifiedCount !== 1) return NextResponse.json({ error: 'Order already closed.' }, { status: 409 });
      await saveBalances(acc, cancelOrder(toBalances(acc), { id: String(o._id), side: o.side, type: o.type, qtyBtc: o.qtyBtc, price: o.price, lockedUsdt: o.lockedUsdt, lockedBtc: o.lockedBtc }));
      return NextResponse.json({ success: true, message: o.market === 'FUTURES' ? `Futures limit ${o.side === 'BUY' ? 'long' : 'short'} cancelled; margin released.` : `${o.type === 'STOP' ? 'Stop' : 'Limit'} ${o.side.toLowerCase()} order cancelled; funds released.` });
    }

    if (['futuresOpen', 'futuresClose', 'futuresTpsl', 'futuresCloseAll'].includes(body?.action)) {
      return await futuresAction(userId, body);
    }

    const live = await getLiveBtcPrice();
    if (!live || live.stale) return NextResponse.json({ error: 'Live BTC price unavailable — try again in a moment.' }, { status: 503 });
    const price = live.price;
    const acc = await getAccount(userId, price);
    await matchOpenOrders(userId, acc, price).catch(() => 0);

    let side: 'BUY' | 'SELL' = body?.side === 'SELL' ? 'SELL' : 'BUY';
    let type: 'MARKET' | 'LIMIT' | 'STOP' = ['LIMIT', 'STOP'].includes(body?.type) ? body.type : 'MARKET';
    let signal = null;
    const followSignal = body?.followSignal === true;
    let qtyBtc = Number(body?.qtyBtc);
    const quoteUsd = Number(body?.amountUsd);
    if (followSignal) {
      signal = await latestPredictionSignal();
      if (!signal) return NextResponse.json({ error: 'No FinTrack prediction is available yet.' }, { status: 400 });
      if (signal.predictedDirection === 'NEUTRAL') return NextResponse.json({ error: 'The latest FinTrack signal is NEUTRAL — no trade suggested.' }, { status: 400 });
      side = signal.predictedDirection === 'BULLISH' ? 'BUY' : 'SELL';
      type = 'MARKET';
      if (side === 'SELL') {
        // spot account: a bearish signal means "reduce BTC"; sell up to the amount, capped at the free BTC
        if (acc.btc * price < MIN_NOTIONAL_USD) {
          return NextResponse.json(
            { error: `Bearish signal, but you hold ${round(acc.btc, 6)} free BTC. A spot demo account cannot sell BTC it does not own (no short selling) — buy BTC first, or reset the account (starts with ${START_BTC} BTC).` },
            { status: 400 }
          );
        }
        qtyBtc = Math.min(acc.btc, (Number.isFinite(quoteUsd) && quoteUsd > 0 ? quoteUsd : acc.btc * price) / price);
      }
    }

    const placed = placeOrder(toBalances(acc), { side, type, qtyBtc: Number.isFinite(qtyBtc) ? qtyBtc : undefined, quoteUsd, price: Number(body?.price) }, price);
    if (placed.kind === 'filled') {
      await saveBalances(acc, placed.balances);
      const saved = await PaperTrade.create({ userId, ...tradeFields(placed.fill), orderType: 'MARKET', priceSource: live.source, followedSignal: followSignal, signal });
      return NextResponse.json({
        success: true,
        message: `Market ${side === 'BUY' ? 'buy' : 'sell'} filled: ${round(placed.fill.qtyBtc, 6)} BTC at $${round(price).toLocaleString()}${followSignal ? ' (following FinTrack signal)' : ''}.`,
        trade: { ...saved.toObject(), _id: String(saved._id) },
      });
    }
    await saveBalances(acc, placed.balances);
    const order = await PaperOrder.create({ userId, ...placed.order, lastCheckedAt: new Date() });
    return NextResponse.json({
      success: true,
      message: `${type === 'STOP' ? 'Stop' : 'Limit'} ${side.toLowerCase()} order placed: ${placed.order.qtyBtc} BTC at $${round(placed.order.price).toLocaleString()}.`,
      order: { ...order.toObject(), _id: String(order._id) },
    });
  } catch (e) {
    if (e instanceof OrderError || e instanceof FuturesError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('paper order', e);
    return NextResponse.json({ error: 'Order failed' }, { status: 500 });
  }
}

const num = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));

async function futuresAction(userId: string, body: any) {
  const live = await getLiveBtcPrice();
  if (!live || live.stale) return NextResponse.json({ error: 'Live BTC price unavailable — try again in a moment.' }, { status: 503 });
  const price = live.price;
  const acc = await getAccount(userId, price);
  await matchFutures(userId, acc, price).catch(() => 0);

  if (body.action === 'futuresOpen') {
    const side: PosSide = body.side === 'SHORT' ? 'SHORT' : 'LONG';
    const leverage = Number(body.leverage);
    const marginUsd = Number(body.marginUsd);
    const takeProfit = num(body.takeProfit);
    const stopLoss = num(body.stopLoss);
    const limit = body.type === 'LIMIT' ? Number(body.price) : null;
    if (limit !== null && !limitIsMarketable(side, limit, price)) {
      if (!(limit > 0)) throw new FuturesError('Enter a limit price.');
      // reserve margin + maker fee until the order fills or is cancelled
      const sized = openPosition(acc.cashUsd, { side, leverage, marginUsd, price: limit, maker: true, takeProfit, stopLoss });
      const b = toBalances(acc);
      await saveBalances(acc, { ...b, usdt: b.usdt - sized.costUsd, lockedUsdt: b.lockedUsdt + sized.costUsd });
      const order = await PaperOrder.create({
        userId, market: 'FUTURES', side: side === 'LONG' ? 'BUY' : 'SELL', type: 'LIMIT', qtyBtc: sized.position.qtyBtc, price: limit,
        lockedUsdt: sized.costUsd, leverage: sized.position.leverage, marginUsd, takeProfit, stopLoss, lastCheckedAt: new Date(),
      });
      return NextResponse.json({ success: true, message: `Limit ${side.toLowerCase()} placed: ${sized.position.qtyBtc} BTC at $${round(limit).toLocaleString()} (${sized.position.leverage}x).`, order: { ...order.toObject(), _id: String(order._id) } });
    }
    const { position, costUsd, feeUsd } = openPosition(acc.cashUsd, { side, leverage, marginUsd, price, takeProfit, stopLoss });
    const doc = await createPosition(userId, acc, position, costUsd, feeUsd, 0, live.source, limit !== null ? 'LIMIT' : 'MARKET');
    return NextResponse.json({
      success: true,
      message: `${side === 'LONG' ? 'Long' : 'Short'} opened: ${position.qtyBtc} BTC at $${round(price).toLocaleString()}, ${position.leverage}x, margin ${round(marginUsd)} USDT. Liq. $${liquidationPrice(position).toLocaleString()}.`,
      position: { ...doc.toObject(), _id: String(doc._id) },
    });
  }

  if (body.action === 'futuresCloseAll') {
    const open = await PaperPosition.find({ userId, status: 'OPEN' });
    let pnl = 0;
    for (const p of open as any[]) pnl += (await settlePosition(userId, acc, p, price, 1, 'MANUAL', live.source)).realizedPnlUsd;
    return NextResponse.json({ success: true, message: open.length ? `Closed ${open.length} position(s) at $${round(price).toLocaleString()}. Realized ${pnl >= 0 ? '+' : ''}${round(pnl)} USDT.` : 'No open positions.' });
  }

  const p: any = await PaperPosition.findOne({ _id: body.positionId, userId, status: 'OPEN' });
  if (!p) return NextResponse.json({ error: 'Position not found or already closed.' }, { status: 404 });

  if (body.action === 'futuresClose') {
    const fraction = body.fraction === undefined ? 1 : Number(body.fraction);
    const res = await settlePosition(userId, acc, p, price, fraction, 'MANUAL', live.source);
    return NextResponse.json({
      success: true,
      message: `${res.remaining ? 'Partly closed' : 'Closed'} ${p.side.toLowerCase()} ${round(res.qtyBtc, 6)} BTC at $${round(price).toLocaleString()}. Realized ${res.realizedPnlUsd >= 0 ? '+' : ''}${round(res.realizedPnlUsd)} USDT (after fees).`,
    });
  }

  // futuresTpsl: set or clear take-profit / stop-loss on an open position
  const takeProfit = num(body.takeProfit);
  const stopLoss = num(body.stopLoss);
  validateTpSl(p.side, price, takeProfit, stopLoss, liquidationPrice(p));
  await PaperPosition.updateOne({ _id: p._id, status: 'OPEN' }, { $set: { takeProfit, stopLoss } });
  return NextResponse.json({ success: true, message: `TP/SL updated: TP ${takeProfit ? '$' + takeProfit.toLocaleString() : 'none'}, SL ${stopLoss ? '$' + stopLoss.toLocaleString() : 'none'}.` });
}
