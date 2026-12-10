import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FUT_TAKER_FEE,
  FuturesError,
  checkTriggers,
  closePosition,
  limitIsMarketable,
  limitReached,
  liquidationPrice,
  openPosition,
  roePct,
  unrealizedPnl,
} from '../src/lib/paper-futures.ts';

test('opening a 10x long sizes the position from margin x leverage and charges the taker fee', () => {
  const { position, costUsd, feeUsd } = openPosition(1000, { side: 'LONG', leverage: 10, marginUsd: 100, price: 50_000 });
  assert.equal(position.qtyBtc, 0.02);
  assert.equal(feeUsd, 1000 * FUT_TAKER_FEE);
  assert.equal(costUsd, 100 + 0.5);
});

test('not enough free USDT is refused', () => {
  assert.throws(() => openPosition(50, { side: 'SHORT', leverage: 5, marginUsd: 100, price: 50_000 }), FuturesError);
});

test('leverage outside 1-125x is refused', () => {
  assert.throws(() => openPosition(1000, { side: 'LONG', leverage: 0, marginUsd: 100, price: 50_000 }), /Leverage/);
  assert.throws(() => openPosition(1000, { side: 'LONG', leverage: 200, marginUsd: 100, price: 50_000 }), /Leverage/);
});

test('PnL and ROE for long and short', () => {
  const long = { side: 'LONG' as const, qtyBtc: 0.02, entryPrice: 50_000, leverage: 10, marginUsd: 100 };
  assert.equal(unrealizedPnl(long, 51_000), 20);
  assert.equal(roePct(long, 51_000), 20);
  const short = { ...long, side: 'SHORT' as const };
  assert.equal(unrealizedPnl(short, 51_000), -20);
});

test('liquidation price follows isolated margin with 0.4% maintenance', () => {
  assert.equal(liquidationPrice({ side: 'LONG', entryPrice: 50_000, leverage: 10 }), 45_200);
  assert.equal(liquidationPrice({ side: 'SHORT', entryPrice: 50_000, leverage: 10 }), 54_800);
});

test('TP/SL on the wrong side of the price are refused', () => {
  assert.throws(() => openPosition(1000, { side: 'LONG', leverage: 10, marginUsd: 100, price: 50_000, takeProfit: 49_000 }), /take-profit/);
  assert.throws(() => openPosition(1000, { side: 'SHORT', leverage: 10, marginUsd: 100, price: 50_000, stopLoss: 49_000 }), /stop-loss/);
  assert.throws(() => openPosition(1000, { side: 'LONG', leverage: 10, marginUsd: 100, price: 50_000, stopLoss: 44_000 }), /liquidation/);
});

test('closing returns margin + PnL - fee; partial close keeps the rest open', () => {
  const p = { side: 'LONG' as const, qtyBtc: 0.02, entryPrice: 50_000, leverage: 10, marginUsd: 100 };
  const full = closePosition(p, 52_000);
  assert.equal(full.remaining, null);
  assert.equal(Math.round(full.returnedUsd * 100) / 100, Math.round((100 + 40 - 0.02 * 52_000 * FUT_TAKER_FEE) * 100) / 100);
  const half = closePosition(p, 52_000, 0.5);
  assert.equal(half.qtyBtc, 0.01);
  assert.equal(half.remaining?.qtyBtc, 0.01);
  assert.equal(half.remaining?.marginUsd, 50);
});

test('triggers: stop-loss, liquidation and take-profit', () => {
  const p = { side: 'LONG' as const, qtyBtc: 0.02, entryPrice: 50_000, leverage: 10, marginUsd: 100, takeProfit: 52_000, stopLoss: 49_000 };
  assert.equal(checkTriggers(p, 49_500, 51_000), null);
  assert.deepEqual(checkTriggers(p, 48_900, 50_100), { reason: 'STOP_LOSS', price: 49_000 });
  assert.deepEqual(checkTriggers(p, 50_000, 52_100), { reason: 'TAKE_PROFIT', price: 52_000 });
  assert.equal(checkTriggers({ ...p, stopLoss: null }, 45_000, 50_000)?.reason, 'LIQUIDATION');
  // a bar touching both the stop and the target closes at the stop (conservative)
  assert.equal(checkTriggers(p, 48_000, 53_000)?.reason, 'STOP_LOSS');
  const s = { ...p, side: 'SHORT' as const, takeProfit: 48_000, stopLoss: 51_000 };
  assert.equal(checkTriggers(s, 47_900, 50_000)?.reason, 'TAKE_PROFIT');
  assert.equal(checkTriggers(s, 50_000, 51_200)?.reason, 'STOP_LOSS');
});

test('limit orders', () => {
  assert.equal(limitIsMarketable('LONG', 51_000, 50_000), true);
  assert.equal(limitIsMarketable('SHORT', 51_000, 50_000), false);
  assert.equal(limitReached('LONG', 49_000, 48_990, 50_000), true);
  assert.equal(limitReached('SHORT', 51_000, 49_000, 50_999), false);
});
