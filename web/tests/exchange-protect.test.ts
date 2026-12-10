import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protectRequest } from '../src/lib/exchange/binance.ts';

test('TP + SL becomes one SELL OCO: limit-maker above, stop-loss-limit below', () => {
  const r = protectRequest({ symbol: 'BTCUSDT', quantity: '0.01', takeProfit: '60000', stopPrice: '45000', stopLimit: '44775', clientId: 'ft_x' });
  assert.equal(r.path, '/api/v3/orderList/oco');
  assert.equal(r.params.side, 'SELL');
  assert.equal(r.params.aboveType, 'LIMIT_MAKER');
  assert.equal(r.params.abovePrice, '60000');
  assert.equal(r.params.belowType, 'STOP_LOSS_LIMIT');
  assert.equal(r.params.belowStopPrice, '45000');
  assert.equal(r.params.belowPrice, '44775');
});

test('stop-loss only is a STOP_LOSS_LIMIT sell', () => {
  const r = protectRequest({ symbol: 'BTCUSDT', quantity: '0.01', stopPrice: '45000', stopLimit: '44775', clientId: 'ft_x' });
  assert.equal(r.path, '/api/v3/order');
  assert.equal(r.params.type, 'STOP_LOSS_LIMIT');
  assert.equal(r.params.stopPrice, '45000');
});

test('take-profit only is a maker limit sell', () => {
  const r = protectRequest({ symbol: 'BTCUSDT', quantity: '0.01', takeProfit: '60000', clientId: 'ft_x' });
  assert.equal(r.params.type, 'LIMIT_MAKER');
  assert.equal(r.params.price, '60000');
});
