import { NextResponse, type NextRequest } from 'next/server';
import crypto from 'crypto';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongoose';
import ExchangeOrder from '@/models/ExchangeOrder';
import ActivityLog from '@/models/ActivityLog';
import {
  averageFillPrice,
  cancelOrder,
  explainBinanceError,
  floorToStep,
  isSupportedSymbol,
  openOrders,
  placeOrder,
  queryOrder,
  recentOrders,
  symbolRules,
  testOrder,
  ticker,
  type OrderInput,
} from '@/lib/exchange/binance';
import { liveTradingEnabled, loadConnection, maxOrderUsd, requireUserId } from '@/lib/exchange/access';

export const dynamic = 'force-dynamic';

const MAX_ORDERS_PER_MINUTE = 10;
const LIMIT_PRICE_BAND = 0.2; // limit price must be within ±20% of market (fat-finger guard)

function summarize(o: any) {
  return {
    orderId: o.orderId,
    clientOrderId: o.clientOrderId,
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    status: o.status,
    price: Number(o.price) || null,
    stopPrice: Number(o.stopPrice) || null,
    orderListId: typeof o.orderListId === 'number' && o.orderListId >= 0 ? o.orderListId : null,
    origQty: Number(o.origQty),
    executedQty: Number(o.executedQty),
    cummulativeQuoteQty: Number(o.cummulativeQuoteQty),
    avgPrice: averageFillPrice(o),
    time: o.time || o.transactTime || null,
    updateTime: o.updateTime || null,
  };
}

/** Open orders + recent order history for one connection and symbol. */
export async function GET(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const symbol = sp.get('symbol') || 'BTCUSDT';
  if (!isSupportedSymbol(symbol)) return NextResponse.json({ error: 'Unsupported symbol' }, { status: 400 });
  const loaded = await loadConnection(userId, sp.get('connectionId'));
  if (!loaded) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  try {
    const [open, recent] = await Promise.all([
      openOrders(loaded.env, loaded.creds, symbol),
      recentOrders(loaded.env, loaded.creds, symbol, 50),
    ]);
    const fromFinTrack = await ExchangeOrder.find({ userId, connectionId: loaded.conn._id, symbol })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();
    const byClientId = new Map(fromFinTrack.map((o: any) => [o.clientOrderId, o]));
    // keep the local audit trail in sync with Binance's final status
    for (const o of recent) {
      const local: any = byClientId.get(o.clientOrderId);
      if (local && (local.status !== o.status || local.executedQty !== o.executedQty)) {
        await ExchangeOrder.updateOne(
          { _id: local._id },
          { $set: { status: o.status, executedQty: o.executedQty, cummulativeQuoteQty: o.cummulativeQuoteQty, avgPrice: averageFillPrice(o) } }
        );
      }
    }
    return NextResponse.json(
      {
        success: true,
        environment: loaded.env,
        openOrders: open.map(summarize),
        history: recent
          .map((o: any) => ({ ...summarize(o), placedViaFinTrack: byClientId.has(o.clientOrderId), signal: (byClientId.get(o.clientOrderId) as any)?.signalContext || null }))
          .sort((a: any, b: any) => (b.time || 0) - (a.time || 0)),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    const e = explainBinanceError(err);
    return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
  }
}

async function latestSignal() {
  try {
    const db = mongoose.connection.db;
    const art = await db
      ?.collection('news')
      .find({ predicted_direction: { $exists: true } }, { projection: { title: 1, predicted_direction: 1, estimated_price_change_pct: 1, impact: 1, published_at: 1 } })
      .sort({ published_at: -1 })
      .limit(1)
      .next();
    return art
      ? {
          title: art.title,
          predictedDirection: art.predicted_direction,
          estimatedPriceChangePct: art.estimated_price_change_pct,
          impact: art.impact,
          publishedAt: art.published_at,
        }
      : null;
  } catch {
    return null;
  }
}

/**
 * Validate (preview: true) or place (confirm: true) an order.
 * body: { connectionId, symbol, side: BUY|SELL, type: MARKET|LIMIT, amount, amountUnit: 'base'|'quote', price? }
 */
export async function POST(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const { symbol, side, type } = body || {};
  const preview = body?.preview === true;
  if (!preview && body?.confirm !== true) {
    return NextResponse.json({ error: 'Orders must be previewed and explicitly confirmed.' }, { status: 400 });
  }
  if (!isSupportedSymbol(symbol)) return NextResponse.json({ error: 'Unsupported symbol' }, { status: 400 });
  if (side !== 'BUY' && side !== 'SELL') return NextResponse.json({ error: 'Side must be BUY or SELL' }, { status: 400 });
  if (type !== 'MARKET' && type !== 'LIMIT') return NextResponse.json({ error: 'Type must be MARKET or LIMIT' }, { status: 400 });
  const amount = Number(body?.amount);
  const unit = body?.amountUnit === 'quote' ? 'quote' : 'base';
  if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: 'Enter a positive amount' }, { status: 400 });

  const loaded = await loadConnection(userId, body?.connectionId);
  if (!loaded) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  const { env, creds, conn } = loaded;
  if (!conn.canTrade) {
    return NextResponse.json({ error: 'This API key has no Spot trading permission. Enable "Spot & Margin Trading" for the key in Binance and reconnect.' }, { status: 403 });
  }
  if (env === 'live' && !liveTradingEnabled()) {
    return NextResponse.json(
      { error: 'Live (real-money) exchange trading is switched off by the operator. Use the Binance Testnet connection, or set FINTRACK_ENABLE_LIVE_EXCHANGE_TRADING=true on the server.', code: 'LIVE_TRADING_DISABLED' },
      { status: 403 }
    );
  }

  await connectToDatabase();
  if (!preview) {
    const recentCount = await ExchangeOrder.countDocuments({ userId, createdAt: { $gte: new Date(Date.now() - 60_000) } });
    if (recentCount >= MAX_ORDERS_PER_MINUTE) {
      return NextResponse.json({ error: 'Too many orders in the last minute. Please wait.' }, { status: 429 });
    }
  }

  try {
    const [rules, t] = await Promise.all([symbolRules(env, symbol), ticker(env, symbol)]);
    if (rules.status !== 'TRADING') return NextResponse.json({ error: `${symbol} is not trading right now (${rules.status}).` }, { status: 400 });
    const market = t.price;

    const order: OrderInput = { symbol, side, type, clientOrderId: `ft_${crypto.randomBytes(10).toString('hex')}` };
    let notional: number;
    let limitPrice: number | null = null;

    if (type === 'LIMIT') {
      limitPrice = Number(body?.price);
      if (!Number.isFinite(limitPrice) || limitPrice <= 0) return NextResponse.json({ error: 'Enter a limit price' }, { status: 400 });
      if (Math.abs(limitPrice - market) / market > LIMIT_PRICE_BAND) {
        return NextResponse.json({ error: `Limit price must be within ±${LIMIT_PRICE_BAND * 100}% of the market price (${market.toFixed(2)}).` }, { status: 400 });
      }
      order.price = floorToStep(limitPrice, rules.tickSize);
      const qty = unit === 'quote' ? amount / Number(order.price) : amount;
      order.quantity = floorToStep(qty, rules.stepSize);
      notional = Number(order.quantity) * Number(order.price);
    } else if (side === 'BUY' && unit === 'quote') {
      order.quoteOrderQty = amount.toFixed(Math.min(rules.quotePrecision, 2));
      notional = Number(order.quoteOrderQty);
    } else {
      const qty = unit === 'quote' ? amount / market : amount;
      order.quantity = floorToStep(qty, rules.stepSize);
      notional = Number(order.quantity) * market;
    }

    if (order.quantity !== undefined && (Number(order.quantity) <= 0 || Number(order.quantity) < Number(rules.minQty))) {
      return NextResponse.json({ error: `Amount is below the minimum ${rules.minQty} ${rules.baseAsset}.` }, { status: 400 });
    }
    if (notional < rules.minNotional) {
      return NextResponse.json({ error: `Order value ${notional.toFixed(2)} ${rules.quoteAsset} is below Binance's minimum of ${rules.minNotional} ${rules.quoteAsset}.` }, { status: 400 });
    }
    const cap = maxOrderUsd(env);
    if (notional > cap) {
      return NextResponse.json({ error: `Order value ${notional.toFixed(2)} exceeds FinTrack's per-order limit of ${cap} ${rules.quoteAsset} for ${env}.` }, { status: 400 });
    }

    const summary = {
      environment: env,
      symbol,
      side,
      type,
      quantity: order.quantity ?? null,
      quoteOrderQty: order.quoteOrderQty ?? null,
      price: order.price ?? null,
      marketPrice: market,
      estimatedNotional: Number(notional.toFixed(2)),
      quoteAsset: rules.quoteAsset,
      baseAsset: rules.baseAsset,
    };

    if (preview) {
      await testOrder(env, creds, order); // Binance validates everything except balance
      return NextResponse.json({ success: true, preview: summary, signal: await latestSignal() });
    }

    const signal = await latestSignal();
    const local = await ExchangeOrder.create({
      userId,
      connectionId: conn._id,
      environment: env,
      symbol,
      side,
      type,
      requestedQuantity: order.quantity || '',
      requestedQuoteQty: order.quoteOrderQty || '',
      limitPrice: order.price || '',
      clientOrderId: order.clientOrderId,
      status: 'SUBMITTING',
      estimatedNotionalUsd: notional,
      signalContext: signal,
    });
    let placed: any;
    try {
      placed = await placeOrder(env, creds, order);
    } catch (err) {
      const e = explainBinanceError(err);
      await ExchangeOrder.updateOne({ _id: local._id }, { $set: { status: 'REJECTED', errorMessage: e.error } });
      return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
    }
    await ExchangeOrder.updateOne(
      { _id: local._id },
      {
        $set: {
          exchangeOrderId: placed.orderId,
          status: placed.status,
          executedQty: placed.executedQty,
          cummulativeQuoteQty: placed.cummulativeQuoteQty,
          avgPrice: averageFillPrice(placed),
          commission: (placed.fills || []).map((f: any) => ({ amount: f.commission, asset: f.commissionAsset })),
          transactTime: placed.transactTime ? new Date(placed.transactTime) : new Date(),
        },
      }
    );
    conn.lastUsedAt = new Date();
    await conn.save();
    try {
      await ActivityLog.create({
        userId,
        action: `Binance ${env} ${type} ${side} ${symbol} — ${placed.status} (order ${placed.orderId})`,
        status: 'Success',
        type: 'success',
        ip: req.headers.get('x-forwarded-for') || 'Unknown IP',
      });
    } catch {}
    return NextResponse.json({
      success: true,
      message: `${side} order ${placed.status === 'FILLED' ? 'filled' : 'placed'} on Binance ${env === 'testnet' ? 'Testnet' : ''}.`,
      order: summarize(placed),
    });
  } catch (err) {
    const e = explainBinanceError(err);
    return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
  }
}

export async function DELETE(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const symbol = sp.get('symbol') || '';
  const orderId = Number(sp.get('orderId'));
  if (!isSupportedSymbol(symbol) || !Number.isSafeInteger(orderId)) {
    return NextResponse.json({ error: 'Invalid order' }, { status: 400 });
  }
  const loaded = await loadConnection(userId, sp.get('connectionId'));
  if (!loaded) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  try {
    const res = await cancelOrder(loaded.env, loaded.creds, symbol, orderId);
    const final = await queryOrder(loaded.env, loaded.creds, symbol, orderId).catch(() => res);
    await ExchangeOrder.updateOne(
      { userId, clientOrderId: final.clientOrderId || res.origClientOrderId },
      { $set: { status: final.status, executedQty: final.executedQty } }
    );
    return NextResponse.json({ success: true, message: 'Order cancelled.', order: summarize(final) });
  } catch (err) {
    const e = explainBinanceError(err);
    return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
  }
}
