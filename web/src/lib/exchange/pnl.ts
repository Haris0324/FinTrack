/**
 * Profit and loss for a spot exchange account, from its own trade list (Binance GET /api/v3/myTrades).
 * Average-cost method, like the exchange app's "Today's PnL / Avg. cost":
 *  - a buy adds to the holding at its price (+ commission paid in the quote asset)
 *  - a sell realizes (price - avg cost) x qty, minus commission
 * Coins that were already in the account before the first listed trade (for example the testnet's free
 * starting balance) have no known cost: sells of those are reported as `untrackedSellQty` instead of PnL.
 */
export type ExTrade = { time: number; isBuyer: boolean; price: number; qty: number; quoteQty: number; commission: number; commissionAsset: string };

export function spotPnl(trades: ExTrade[], baseAsset: string, quoteAsset: string, markPrice: number | null) {
  let held = 0; // base bought through listed trades and not yet sold
  let cost = 0; // quote paid for `held`
  let realized = 0;
  let fees = 0;
  let untrackedSellQty = 0;
  const rows: Array<ExTrade & { realizedPnl: number | null; avgCostAfter: number | null }> = [];
  for (const t of [...trades].sort((a, b) => a.time - b.time)) {
    const feeQuote = t.commissionAsset === quoteAsset ? t.commission : t.commissionAsset === baseAsset ? t.commission * t.price : 0;
    fees += feeQuote;
    if (t.isBuyer) {
      const qty = t.commissionAsset === baseAsset ? t.qty - t.commission : t.qty;
      held += qty;
      cost += t.quoteQty + (t.commissionAsset === quoteAsset ? t.commission : 0);
      rows.push({ ...t, realizedPnl: null, avgCostAfter: held > 0 ? cost / held : null });
    } else {
      const tracked = Math.min(t.qty, held);
      const untracked = t.qty - tracked;
      untrackedSellQty += untracked;
      const avg = held > 0 ? cost / held : 0;
      const proceeds = tracked * t.price - (tracked > 0 ? feeQuote * (tracked / t.qty) : 0);
      const pnl = tracked > 0 ? proceeds - avg * tracked : null;
      if (pnl !== null) realized += pnl;
      held -= tracked;
      cost -= avg * tracked;
      if (held < 1e-12) { held = 0; cost = 0; }
      rows.push({ ...t, realizedPnl: pnl, avgCostAfter: held > 0 ? cost / held : null });
    }
  }
  const avgCost = held > 0 ? cost / held : null;
  const unrealized = markPrice && held > 0 ? (markPrice - (avgCost as number)) * held : null;
  return {
    trackedQty: held,
    avgCost,
    costBasis: cost,
    realizedPnl: realized,
    unrealizedPnl: unrealized,
    unrealizedPct: unrealized !== null && cost > 0 ? (unrealized / cost) * 100 : null,
    feesQuote: fees,
    untrackedSellQty,
    trades: rows.reverse(),
  };
}
