import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spotPnl, type ExTrade } from '../src/lib/exchange/pnl.ts';

const t = (time: number, isBuyer: boolean, price: number, qty: number, commission = 0, commissionAsset = 'USDT'): ExTrade =>
  ({ time, isBuyer, price, qty, quoteQty: price * qty, commission, commissionAsset });

test('average cost and unrealized PnL after two buys', () => {
  const r = spotPnl([t(1, true, 50_000, 0.1), t(2, true, 60_000, 0.1)], 'BTC', 'USDT', 58_000);
  assert.equal(r.avgCost, 55_000);
  assert.equal(Math.round(r.unrealizedPnl! * 100) / 100, 600);
});

test('a sell realizes PnL against the average cost', () => {
  const r = spotPnl([t(1, true, 50_000, 0.2), t(2, false, 55_000, 0.1, 5.5)], 'BTC', 'USDT', 55_000);
  assert.equal(Math.round(r.realizedPnl * 100) / 100, 500 - 5.5);
  assert.equal(Math.round(r.trackedQty * 1e8) / 1e8, 0.1);
  assert.equal(r.avgCost, 50_000);
});

test('coins held before the first trade are not given a made-up cost', () => {
  const r = spotPnl([t(1, false, 50_000, 0.5)], 'BTC', 'USDT', 50_000);
  assert.equal(r.realizedPnl, 0);
  assert.equal(r.untrackedSellQty, 0.5);
  assert.equal(r.trades[0].realizedPnl, null);
});

test('commission paid in BTC reduces the quantity received', () => {
  const r = spotPnl([t(1, true, 50_000, 0.1, 0.0001, 'BTC')], 'BTC', 'USDT', 50_000);
  assert.equal(Math.round(r.trackedQty * 1e8) / 1e8, 0.0999);
});
