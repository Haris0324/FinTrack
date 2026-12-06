import { NextResponse, type NextRequest } from 'next/server';
import connectToDatabase from '@/lib/mongoose';
import PaperAccount from '@/models/PaperAccount';
import PaperTrade from '@/models/PaperTrade';
import { getLiveBtcPrice } from '@/lib/btc-price';
import { latestPredictionSignal } from '@/lib/latest-signal';
import { sessionUserId, unauthorized } from '@/lib/user-session';

export const dynamic = 'force-dynamic';

const FEE_RATE = 0.001; // 0.1 % per trade, like Binance spot
const MIN_TRADE_USD = 10;
const STARTING_BALANCE = 10000;
const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

async function getAccount(userId: string) {
  return (
    (await PaperAccount.findOne({ userId })) ||
    (await PaperAccount.create({ userId, startingBalanceUsd: STARTING_BALANCE, cashUsd: STARTING_BALANCE }))
  );
}

function snapshot(acc: any, price: number | null) {
  const btcValue = price ? acc.btc * price : null;
  const equity = btcValue !== null ? acc.cashUsd + btcValue : null;
  return {
    startingBalanceUsd: acc.startingBalanceUsd,
    cashUsd: round(acc.cashUsd),
    btc: round(acc.btc, 8),
    costBasisUsd: round(acc.costBasisUsd),
    avgEntryPrice: acc.btc > 0 ? round(acc.costBasisUsd / acc.btc) : null,
    btcValueUsd: btcValue !== null ? round(btcValue) : null,
    equityUsd: equity !== null ? round(equity) : null,
    unrealizedPnlUsd: btcValue !== null ? round(btcValue - acc.costBasisUsd) : null,
    realizedPnlUsd: round(acc.realizedPnlUsd),
    feesPaidUsd: round(acc.feesPaidUsd),
    totalReturnPct: equity !== null ? round(((equity - acc.startingBalanceUsd) / acc.startingBalanceUsd) * 100) : null,
    resetCount: acc.resetCount,
  };
}

export async function GET() {
  const userId = await sessionUserId();
  if (!userId) return unauthorized();
  await connectToDatabase();
  const [acc, live, signal] = await Promise.all([getAccount(userId), getLiveBtcPrice(), latestPredictionSignal()]);
  const trades = await PaperTrade.find({ userId }).sort({ createdAt: -1 }).limit(100).lean();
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

  if (body?.action === 'reset') {
    await PaperTrade.deleteMany({ userId });
    await PaperAccount.updateOne(
      { userId },
      { $set: { cashUsd: STARTING_BALANCE, startingBalanceUsd: STARTING_BALANCE, btc: 0, costBasisUsd: 0, realizedPnlUsd: 0, feesPaidUsd: 0 }, $inc: { resetCount: 1 } },
      { upsert: true }
    );
    return NextResponse.json({ success: true, message: `Paper account reset to $${STARTING_BALANCE.toLocaleString()}.` });
  }

  const live = await getLiveBtcPrice();
  if (!live || live.stale) return NextResponse.json({ error: 'Live BTC price unavailable — try again in a moment.' }, { status: 503 });
  const price = live.price;

  let side: 'BUY' | 'SELL' = body?.side === 'SELL' ? 'SELL' : 'BUY';
  let signal = null;
  const followSignal = body?.followSignal === true;
  if (followSignal) {
    signal = await latestPredictionSignal();
    if (!signal) return NextResponse.json({ error: 'No FinTrack prediction is available yet.' }, { status: 400 });
    if (signal.predictedDirection === 'NEUTRAL') {
      return NextResponse.json({ error: 'The latest FinTrack signal is NEUTRAL — no trade suggested.' }, { status: 400 });
    }
    side = signal.predictedDirection === 'BULLISH' ? 'BUY' : 'SELL';
  }

  const acc = await getAccount(userId);
  const amountUsd = Number(body?.amountUsd);
  const btcQtyIn = Number(body?.btcQty);

  let update: Record<string, any>;
  let trade: Record<string, any>;
  if (side === 'BUY') {
    if (!Number.isFinite(amountUsd) || amountUsd < MIN_TRADE_USD) return NextResponse.json({ error: `Minimum trade is $${MIN_TRADE_USD}.` }, { status: 400 });
    if (amountUsd > acc.cashUsd + 1e-9) return NextResponse.json({ error: `Not enough paper cash ($${round(acc.cashUsd)} available).` }, { status: 400 });
    const fee = amountUsd * FEE_RATE;
    const qty = (amountUsd - fee) / price;
    update = { $inc: { cashUsd: -amountUsd, btc: qty, costBasisUsd: amountUsd, feesPaidUsd: fee } };
    trade = { side, btcQty: qty, priceUsd: price, notionalUsd: amountUsd, feeUsd: fee, realizedPnlUsd: 0 };
  } else {
    let qty = Number.isFinite(btcQtyIn) && btcQtyIn > 0 ? btcQtyIn : Number.isFinite(amountUsd) && amountUsd > 0 ? amountUsd / price : 0;
    if (qty > acc.btc) qty = acc.btc >= qty * 0.999 ? acc.btc : qty; // allow "sell all" rounding
    if (qty <= 0 || qty * price < MIN_TRADE_USD) return NextResponse.json({ error: `Minimum trade is $${MIN_TRADE_USD}.` }, { status: 400 });
    if (qty > acc.btc + 1e-12) return NextResponse.json({ error: `Not enough paper BTC (${round(acc.btc, 8)} available).` }, { status: 400 });
    const proceeds = qty * price;
    const fee = proceeds * FEE_RATE;
    const costPart = acc.btc > 0 ? acc.costBasisUsd * (qty / acc.btc) : 0;
    const pnl = proceeds - fee - costPart;
    update = { $inc: { cashUsd: proceeds - fee, btc: -qty, costBasisUsd: -costPart, realizedPnlUsd: pnl, feesPaidUsd: fee } };
    trade = { side, btcQty: qty, priceUsd: price, notionalUsd: proceeds, feeUsd: fee, realizedPnlUsd: pnl };
  }

  // optimistic concurrency: only apply if the account did not change since we read it
  const res = await PaperAccount.updateOne({ _id: acc._id, __v: acc.__v }, { ...update, $inc: { ...update.$inc, __v: 1 } });
  if (res.modifiedCount !== 1) return NextResponse.json({ error: 'Account changed in another tab — please retry.' }, { status: 409 });
  // clean float dust when a position is fully closed
  await PaperAccount.updateOne({ _id: acc._id, btc: { $lt: 1e-10 } }, { $set: { btc: 0, costBasisUsd: 0 } });

  const saved = await PaperTrade.create({ userId, ...trade, priceSource: live.source, followedSignal: followSignal, signal });
  return NextResponse.json({
    success: true,
    message: `Paper ${side === 'BUY' ? 'bought' : 'sold'} ${round(trade.btcQty, 6)} BTC at $${round(price).toLocaleString()}${followSignal ? ' (following FinTrack signal)' : ''}.`,
    trade: { ...saved.toObject(), _id: String(saved._id) },
  });
}
