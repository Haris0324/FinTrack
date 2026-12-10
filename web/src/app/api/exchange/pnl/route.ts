import { NextResponse, type NextRequest } from 'next/server';
import { explainBinanceError, isSupportedSymbol, myTrades, symbolRules, ticker } from '@/lib/exchange/binance';
import { loadConnection, requireUserId } from '@/lib/exchange/access';
import { spotPnl } from '@/lib/exchange/pnl';

export const dynamic = 'force-dynamic';

/** Realized / unrealized PnL of the connected account for one symbol, from its own trade list. */
export async function GET(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const symbol = sp.get('symbol') || 'BTCUSDT';
  if (!isSupportedSymbol(symbol)) return NextResponse.json({ error: 'Unsupported symbol' }, { status: 400 });
  const loaded = await loadConnection(userId, sp.get('connectionId'));
  if (!loaded) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  try {
    const [trades, rules, t] = await Promise.all([
      myTrades(loaded.env, loaded.creds, symbol, 500),
      symbolRules(loaded.env, symbol),
      ticker(loaded.env, symbol),
    ]);
    const pnl = spotPnl(trades, rules.baseAsset, rules.quoteAsset, t.price);
    return NextResponse.json(
      { success: true, symbol, markPrice: t.price, baseAsset: rules.baseAsset, quoteAsset: rules.quoteAsset, ...pnl, trades: pnl.trades.slice(0, 50) },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    const e = explainBinanceError(err);
    return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
  }
}
