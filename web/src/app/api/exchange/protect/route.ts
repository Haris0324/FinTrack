import { NextResponse, type NextRequest } from 'next/server';
import crypto from 'crypto';
import connectToDatabase from '@/lib/mongoose';
import ActivityLog from '@/models/ActivityLog';
import { explainBinanceError, floorToStep, isSupportedSymbol, placeProtect, symbolRules, ticker } from '@/lib/exchange/binance';
import { liveTradingEnabled, loadConnection, maxOrderUsd, requireUserId } from '@/lib/exchange/access';

export const dynamic = 'force-dynamic';

const STOP_LIMIT_GAP = 0.005; // stop leg's limit sits 0.5 % under the trigger so it still fills in a fast fall

/**
 * Take-profit / stop-loss for BTC already held: a SELL OCO (or a single TP or SL order).
 * body: { connectionId, symbol, quantity, takeProfit?, stopLoss?, confirm: true }
 */
export async function POST(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  if (body?.confirm !== true) return NextResponse.json({ error: 'TP/SL orders must be explicitly confirmed.' }, { status: 400 });
  const symbol = body?.symbol;
  if (!isSupportedSymbol(symbol)) return NextResponse.json({ error: 'Unsupported symbol' }, { status: 400 });
  const qty = Number(body?.quantity);
  const tp = body?.takeProfit ? Number(body.takeProfit) : null;
  const sl = body?.stopLoss ? Number(body.stopLoss) : null;
  if (!(qty > 0)) return NextResponse.json({ error: 'Enter the BTC amount to protect.' }, { status: 400 });
  if (!tp && !sl) return NextResponse.json({ error: 'Enter a take-profit price, a stop-loss price, or both.' }, { status: 400 });

  const loaded = await loadConnection(userId, body?.connectionId);
  if (!loaded) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  const { env, creds, conn } = loaded;
  if (!conn.canTrade) return NextResponse.json({ error: 'This API key has no Spot trading permission.' }, { status: 403 });
  if (env === 'live' && !liveTradingEnabled()) {
    return NextResponse.json({ error: 'Live (real-money) exchange trading is switched off by the operator. Use the Binance Testnet connection.', code: 'LIVE_TRADING_DISABLED' }, { status: 403 });
  }
  try {
    const [rules, t] = await Promise.all([symbolRules(env, symbol), ticker(env, symbol)]);
    const market = t.price;
    if (tp !== null && tp <= market) return NextResponse.json({ error: `Take-profit must be above the market price (${market.toFixed(2)}).` }, { status: 400 });
    if (sl !== null && sl >= market) return NextResponse.json({ error: `Stop-loss must be below the market price (${market.toFixed(2)}).` }, { status: 400 });
    const quantity = floorToStep(qty, rules.stepSize);
    if (Number(quantity) < Number(rules.minQty)) return NextResponse.json({ error: `Amount is below the minimum ${rules.minQty} ${rules.baseAsset}.` }, { status: 400 });
    const notional = Number(quantity) * market;
    if (notional < rules.minNotional) return NextResponse.json({ error: `Order value ${notional.toFixed(2)} is below Binance's minimum of ${rules.minNotional}.` }, { status: 400 });
    if (notional > maxOrderUsd(env)) return NextResponse.json({ error: `Order value exceeds FinTrack's per-order limit for ${env}.` }, { status: 400 });

    const placed = await placeProtect(env, creds, {
      symbol,
      quantity,
      takeProfit: tp !== null ? floorToStep(tp, rules.tickSize) : undefined,
      stopPrice: sl !== null ? floorToStep(sl, rules.tickSize) : undefined,
      stopLimit: sl !== null ? floorToStep(sl * (1 - STOP_LIMIT_GAP), rules.tickSize) : undefined,
      clientId: `ft_${crypto.randomBytes(10).toString('hex')}`,
    });
    await connectToDatabase();
    try {
      await ActivityLog.create({ userId, action: `Binance ${env} TP/SL ${symbol} ${quantity} (TP ${tp ?? '-'}, SL ${sl ?? '-'})`, status: 'Success', type: 'success', ip: req.headers.get('x-forwarded-for') || 'Unknown IP' });
    } catch {}
    return NextResponse.json({
      success: true,
      message: tp && sl ? `TP/SL set on ${quantity} ${rules.baseAsset}: sells at ${tp} or if price falls to ${sl}. When one fills, the other is cancelled.` : tp ? `Take-profit sell placed at ${tp}.` : `Stop-loss placed: sells if price falls to ${sl}.`,
      orderListId: placed?.orderListId ?? null,
    });
  } catch (err) {
    const e = explainBinanceError(err);
    return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
  }
}
