import { NextResponse, type NextRequest } from 'next/server';
import connectToDatabase from '@/lib/mongoose';
import PaperAccount from '@/models/PaperAccount';
import PaperTrade from '@/models/PaperTrade';
import PaperOrder from '@/models/PaperOrder';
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

function snapshot(acc: any, price: number | null) {
  const btcTotal = acc.btc + (acc.lockedBtc || 0);
  const usdtTotal = acc.cashUsd + (acc.lockedUsd || 0);
  const btcValue = price ? btcTotal * price : null;
  const equity = btcValue !== null ? usdtTotal + btcValue : null;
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
    resetCount: acc.resetCount,
  };
}

/** Fill open limit / stop orders whose price the real market reached since they were last checked. */
async function matchOpenOrders(userId: string, acc: any, livePrice: number | null) {
  const open = await PaperOrder.find({ userId, status: 'OPEN' }).sort({ createdAt: 1 });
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
  const [trades, openOrders] = await Promise.all([
    PaperTrade.find({ userId }).sort({ createdAt: -1 }).limit(100).lean(),
    PaperOrder.find({ userId, status: 'OPEN' }).sort({ createdAt: -1 }).lean(),
  ]);
  const sells = trades.filter((t: any) => t.side === 'SELL');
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
      account: snapshot(acc, live?.price ?? null),
      stats,
      signal,
      feeRatePct: FEE_RATE * 100,
      minOrderUsd: MIN_NOTIONAL_USD,
      openOrders: openOrders.map((o: any) => ({ ...o, _id: String(o._id) })),
      trades: trades.map((t: any) => ({ ...t, _id: String(t._id) })),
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
      return NextResponse.json({ success: true, message: `${o.type === 'STOP' ? 'Stop' : 'Limit'} ${o.side.toLowerCase()} order cancelled; funds released.` });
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
    if (e instanceof OrderError) return NextResponse.json({ error: e.message }, { status: 400 });
    console.error('paper order', e);
    return NextResponse.json({ error: 'Order failed' }, { status: 500 });
  }
}
