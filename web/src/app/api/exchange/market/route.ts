import { NextResponse, type NextRequest } from 'next/server';
import { explainBinanceError, isSupportedSymbol, symbolRules, ticker, type ExchangeEnvironment } from '@/lib/exchange/binance';
import { requireUserId } from '@/lib/exchange/access';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const env: ExchangeEnvironment = req.nextUrl.searchParams.get('environment') === 'live' ? 'live' : 'testnet';
  const symbol = req.nextUrl.searchParams.get('symbol') || 'BTCUSDT';
  if (!isSupportedSymbol(symbol)) return NextResponse.json({ error: 'Unsupported symbol' }, { status: 400 });
  try {
    const [t, rules] = await Promise.all([ticker(env, symbol), symbolRules(env, symbol)]);
    return NextResponse.json({ success: true, environment: env, ticker: t, rules }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const e = explainBinanceError(err);
    return NextResponse.json({ error: e.error }, { status: e.status });
  }
}
