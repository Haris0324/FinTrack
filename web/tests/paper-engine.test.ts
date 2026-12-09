import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Balances, type OpenOrder, OrderError, cancelOrder, fillOpenOrder, placeOrder, triggerPrice, FEE_RATE } from '../src/lib/paper-engine.ts';

const fresh = (): Balances => ({ usdt: 10_000, btc: 0, lockedUsdt: 0, lockedBtc: 0, costBasisUsd: 0, realizedPnlUsd: 0, feesPaidUsd: 0 });
const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('market buy by USDT amount spends exactly that amount including the fee', () => {
  const r = placeOrder(fresh(), { side: 'BUY', type: 'MARKET', quoteUsd: 1000 }, 50_000);
  assert.equal(r.kind, 'filled');
  if (r.kind !== 'filled') return;
  close(r.balances.usdt, 9000, 1e-3);
  close(r.balances.btc, 1000 / (50_000 * (1 + FEE_RATE)), 1e-8);
});

test('selling BTC you do not hold is refused with a spot-account message (no shorting)', () => {
  assert.throws(() => placeOrder(fresh(), { side: 'SELL', type: 'MARKET', qtyBtc: 0.01 }, 50_000), (e: unknown) => e instanceof OrderError && /only sell BTC it holds/.test((e as Error).message));
});

test('buy then sell realises P&L after fees', () => {
  const a = placeOrder(fresh(), { side: 'BUY', type: 'MARKET', qtyBtc: 0.1 }, 50_000);
  assert.equal(a.kind, 'filled');
  if (a.kind !== 'filled') return;
  const b = placeOrder(a.balances, { side: 'SELL', type: 'MARKET', qtyBtc: 0.1 }, 55_000);
  assert.equal(b.kind, 'filled');
  if (b.kind !== 'filled') return;
  const expected = 5500 * (1 - FEE_RATE) - 5000 * (1 + FEE_RATE);
  close(b.balances.realizedPnlUsd, expected, 1e-6);
  assert.equal(b.balances.btc, 0);
  assert.equal(b.balances.costBasisUsd, 0);
});

test('limit buy locks USDT, fills at the limit price when the market trades through it', () => {
  const r = placeOrder(fresh(), { side: 'BUY', type: 'LIMIT', qtyBtc: 0.1, price: 48_000 }, 50_000);
  assert.equal(r.kind, 'open');
  if (r.kind !== 'open') return;
  close(r.balances.lockedUsdt, 4800 * (1 + FEE_RATE));
  assert.equal(triggerPrice(r.order, 49_000, 51_000), null);
  assert.equal(triggerPrice(r.order, 47_900, 49_000), 48_000);
  const f = fillOpenOrder(r.balances, { id: 'x', ...r.order }, 48_000);
  close(f.balances.btc, 0.1);
  close(f.balances.lockedUsdt, 0);
  close(f.balances.usdt, 10_000 - 4800 * (1 + FEE_RATE), 1e-6);
});

test('cancel releases the locked funds', () => {
  const r = placeOrder(fresh(), { side: 'BUY', type: 'LIMIT', qtyBtc: 0.1, price: 48_000 }, 50_000);
  if (r.kind !== 'open') return assert.fail();
  const c = cancelOrder(r.balances, { id: 'x', ...r.order });
  close(c.usdt, 10_000);
  close(c.lockedUsdt, 0);
});

test('stop-loss sell must be below market, triggers on the way down and locks the BTC', () => {
  const a = placeOrder(fresh(), { side: 'BUY', type: 'MARKET', qtyBtc: 0.1 }, 50_000);
  if (a.kind !== 'filled') return assert.fail();
  assert.throws(() => placeOrder(a.balances, { side: 'SELL', type: 'STOP', qtyBtc: 0.1, price: 51_000 }, 50_000), OrderError);
  const s = placeOrder(a.balances, { side: 'SELL', type: 'STOP', qtyBtc: 0.1, price: 49_000 }, 50_000);
  if (s.kind !== 'open') return assert.fail();
  close(s.balances.btc, 0);
  close(s.balances.lockedBtc, 0.1);
  assert.equal(triggerPrice(s.order, 49_500, 50_500), null);
  assert.equal(triggerPrice(s.order, 48_900, 50_000), 49_000);
  const f = fillOpenOrder(s.balances, { id: 's', ...s.order }, 49_000);
  close(f.balances.lockedBtc, 0);
  assert.ok(f.fill.realizedPnlUsd < 0);
});

test('a marketable limit order fills immediately at the market price', () => {
  const r = placeOrder({ ...fresh(), btc: 0.1, costBasisUsd: 5000 }, { side: 'SELL', type: 'LIMIT', qtyBtc: 0.01, price: 25_000 }, 50_000);
  assert.equal(r.kind, 'filled');
  if (r.kind === 'filled') assert.equal(r.fill.priceUsd, 50_000);
});

test('orders below the minimum notional are refused', () => {
  assert.throws(() => placeOrder(fresh(), { side: 'BUY', type: 'MARKET', quoteUsd: 5 }, 50_000), OrderError);
});
