import { test } from 'node:test';
import assert from 'node:assert/strict';
import { destinationProblem } from '../src/lib/destination-hint.ts';

test('accepts well-formed mainnet addresses', () => {
  assert.equal(destinationProblem('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'BTC'), null);
  assert.equal(destinationProblem('1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2', 'BTC'), null);
  assert.equal(destinationProblem('0x52908400098527886E0F7030069857D2E4169EE7', 'ETH'), null);
});

test('explains the common mistakes', () => {
  assert.match(destinationProblem('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 'BTC')!, /TESTNET/);
  assert.match(destinationProblem('0x52908400098527886E0F7030069857D2E4169EE7', 'BTC')!, /Ethereum/);
  assert.match(destinationProblem('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'ETH')!, /Bitcoin address/);
  assert.match(destinationProblem('abc', 'BTC')!, /starts with bc1/);
  assert.match(destinationProblem('0x1234', 'ETH')!, /40 hex/);
  assert.match(destinationProblem('bc1q ar0s', 'BTC')!, /spaces/);
});
