/**
 * Live BTC/USDT price from real public sources only (server-side).
 * data-api.binance.vision is Binance's market-data mirror and works from US
 * regions where api.binance.com answers HTTP 451 (e.g. Vercel iad1).
 */
let lastKnown: { price: number; at: number } | null = null;

export async function getLiveBtcPrice(): Promise<{ price: number; source: string; stale: boolean } | null> {
  const sources: Array<[string, string, (d: any) => number]> = [
    ['binance', 'https://data-api.binance.vision/api/v3/ticker/price?symbol=BTCUSDT', (d) => parseFloat(d?.price)],
    ['binance', 'https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT', (d) => parseFloat(d?.price)],
    ['coingecko', 'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd', (d) => Number(d?.bitcoin?.usd)],
  ];
  if (lastKnown && Date.now() - lastKnown.at < 5000) return { price: lastKnown.price, source: 'cache', stale: false };
  for (const [name, url, pick] of sources) {
    try {
      const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
      if (!res.ok) continue;
      const price = pick(await res.json());
      if (Number.isFinite(price) && price > 0) {
        lastKnown = { price, at: Date.now() };
        return { price, source: name, stale: false };
      }
    } catch {}
  }
  return lastKnown ? { price: lastKnown.price, source: 'cache', stale: true } : null;
}
