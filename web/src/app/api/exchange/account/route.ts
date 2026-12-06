import { NextResponse, type NextRequest } from 'next/server';
import { accountInfo, explainBinanceError } from '@/lib/exchange/binance';
import { loadConnection, requireUserId } from '@/lib/exchange/access';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const loaded = await loadConnection(userId, req.nextUrl.searchParams.get('connectionId'));
  if (!loaded) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  try {
    const info = await accountInfo(loaded.env, loaded.creds);
    loaded.conn.status = 'active';
    loaded.conn.lastError = '';
    loaded.conn.canTrade = info.canTrade && loaded.conn.canTrade !== false ? info.canTrade : loaded.conn.canTrade;
    loaded.conn.lastUsedAt = new Date();
    await loaded.conn.save();
    const interesting = ['BTC', 'USDT', 'USDC', 'FDUSD'];
    const balances = info.balances.sort(
      (a: any, b: any) => (interesting.indexOf(a.asset) + 1 || 99) - (interesting.indexOf(b.asset) + 1 || 99)
    );
    return NextResponse.json({ success: true, environment: loaded.env, canTrade: info.canTrade, balances }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    const e = explainBinanceError(err);
    loaded.conn.status = 'error';
    loaded.conn.lastError = e.error;
    await loaded.conn.save().catch(() => {});
    return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
  }
}
