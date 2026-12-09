/**
 * Demo spot-exchange engine for the Paper Trading page (no real money). Pure functions, unit-tested in
 * tests/paper-engine.test.ts. Behaves like a spot exchange's demo account:
 *  - two balances (USDT and BTC), each split into free and locked (locked = reserved by open orders)
 *  - MARKET orders fill at once at the live price
 *  - LIMIT orders rest on the book and fill at their limit price once the real market trades through it
 *  - STOP (stop-market) orders trigger when the real price reaches the stop and fill at the stop price
 *  - open orders can be cancelled, which releases the locked funds
 *  - a spot account cannot sell BTC it does not hold (no short selling)
 */

export const FEE_RATE = 0.001; // 0.1 % taker/maker fee, charged in USDT
export const MIN_NOTIONAL_USD = 10;
export const STOP_BUY_BUFFER = 1.02; // a stop-buy reserves 2 % above the stop price for the fill

export type Side = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT' | 'STOP';

export type Balances = {
  usdt: number; // free USDT
  btc: number; // free BTC
  lockedUsdt: number;
  lockedBtc: number;
  costBasisUsd: number; // USD paid for all BTC held (free + locked)
  realizedPnlUsd: number;
  feesPaidUsd: number;
};

export type OpenOrder = {
  id: string;
  side: Side;
  type: 'LIMIT' | 'STOP';
  qtyBtc: number;
  price: number; // limit price, or stop (trigger) price
  lockedUsdt: number;
  lockedBtc: number;
};

export type Fill = { side: Side; qtyBtc: number; priceUsd: number; notionalUsd: number; feeUsd: number; realizedPnlUsd: number };

export class OrderError extends Error {}

const round8 = (n: number) => Math.round(n * 1e8) / 1e8;
const totalBtc = (b: Balances) => b.btc + b.lockedBtc;

/** Apply a trade to balances. `fromLocked` says the funds come from an order's reservation. */
export function applyFill(b: Balances, side: Side, qty: number, price: number, fromLocked?: { usdt: number; btc: number }): { balances: Balances; fill: Fill } {
  const notional = qty * price;
  const fee = notional * FEE_RATE;
  const n = { ...b };
  let pnl = 0;
  if (side === 'BUY') {
    const cost = notional + fee;
    if (fromLocked) {
      n.lockedUsdt -= fromLocked.usdt;
      n.usdt += fromLocked.usdt - cost; // refund what was reserved but not needed
    } else {
      if (cost > n.usdt + 1e-9) throw new OrderError(`Insufficient USDT: need ${cost.toFixed(2)}, free ${n.usdt.toFixed(2)}.`);
      n.usdt -= cost;
    }
    n.btc += qty;
    n.costBasisUsd += cost;
  } else {
    const held = totalBtc(n);
    const costPart = held > 0 ? n.costBasisUsd * (qty / held) : 0;
    if (fromLocked) {
      n.lockedBtc -= fromLocked.btc;
      n.btc += fromLocked.btc - qty;
    } else {
      if (qty > n.btc + 1e-12) throw new OrderError(`Insufficient BTC: free ${round8(n.btc)} BTC. A spot account can only sell BTC it holds.`);
      n.btc -= qty;
    }
    n.usdt += notional - fee;
    n.costBasisUsd -= costPart;
    pnl = notional - fee - costPart;
    n.realizedPnlUsd += pnl;
  }
  n.feesPaidUsd += fee;
  if (totalBtc(n) < 1e-10) {
    n.btc = 0;
    n.lockedBtc = Math.max(0, n.lockedBtc);
    n.costBasisUsd = 0;
  }
  return { balances: n, fill: { side, qtyBtc: qty, priceUsd: price, notionalUsd: notional, feeUsd: fee, realizedPnlUsd: pnl } };
}

export type OrderRequest = {
  side: Side;
  type: OrderType;
  qtyBtc?: number; // base quantity
  quoteUsd?: number; // MARKET BUY may be given as a USDT amount instead
  price?: number; // LIMIT price or STOP trigger
};

/** Validate and place an order. Market orders return a fill; limit/stop orders return the reservation to store. */
export function placeOrder(b: Balances, req: OrderRequest, marketPrice: number):
  | { kind: 'filled'; balances: Balances; fill: Fill }
  | { kind: 'open'; balances: Balances; order: Omit<OpenOrder, 'id'> } {
  if (!(marketPrice > 0)) throw new OrderError('Live BTC price unavailable.');
  const side = req.side === 'SELL' ? 'SELL' : 'BUY';
  if (req.type === 'MARKET') {
    let qty = Number(req.qtyBtc);
    if (side === 'BUY' && !(qty > 0)) {
      const quote = Number(req.quoteUsd);
      if (!(quote > 0)) throw new OrderError('Enter an amount.');
      qty = quote / (marketPrice * (1 + FEE_RATE)); // spend exactly `quote` including the fee
    }
    if (side === 'SELL' && !(qty > 0) && Number(req.quoteUsd) > 0) qty = Number(req.quoteUsd) / marketPrice;
    if (side === 'SELL' && qty > b.btc && qty <= b.btc * 1.001) qty = b.btc; // "sell all" rounding
    qty = round8(qty);
    if (!(qty > 0) || qty * marketPrice < MIN_NOTIONAL_USD) throw new OrderError(`Minimum order is $${MIN_NOTIONAL_USD}.`);
    const { balances, fill } = applyFill(b, side, qty, marketPrice);
    return { kind: 'filled', balances, fill };
  }

  const price = Number(req.price);
  const qty = round8(Number(req.qtyBtc));
  if (!(price > 0)) throw new OrderError(`Enter a ${req.type === 'LIMIT' ? 'limit' : 'stop'} price.`);
  if (!(qty > 0)) throw new OrderError('Enter a BTC quantity.');
  if (qty * price < MIN_NOTIONAL_USD) throw new OrderError(`Minimum order is $${MIN_NOTIONAL_USD}.`);
  // a limit order that is already marketable executes at once at the (better) market price, like an exchange
  if (req.type === 'LIMIT' && ((side === 'BUY' && price >= marketPrice) || (side === 'SELL' && price <= marketPrice))) {
    const { balances, fill } = applyFill(b, side, qty, marketPrice);
    return { kind: 'filled', balances, fill };
  }
  if (req.type === 'STOP') {
    if (side === 'SELL' && price >= marketPrice) throw new OrderError('A stop-loss sell must be below the current price.');
    if (side === 'BUY' && price <= marketPrice) throw new OrderError('A stop buy must be above the current price.');
  }
  const n = { ...b };
  let lockedUsdt = 0;
  let lockedBtc = 0;
  if (side === 'BUY') {
    lockedUsdt = qty * price * (req.type === 'STOP' ? STOP_BUY_BUFFER : 1) * (1 + FEE_RATE);
    if (lockedUsdt > n.usdt + 1e-9) throw new OrderError(`Insufficient USDT: this order reserves ${lockedUsdt.toFixed(2)}, free ${n.usdt.toFixed(2)}.`);
    n.usdt -= lockedUsdt;
    n.lockedUsdt += lockedUsdt;
  } else {
    if (qty > n.btc + 1e-12) throw new OrderError(`Insufficient BTC: free ${round8(n.btc)} BTC. A spot account can only sell BTC it holds.`);
    lockedBtc = qty;
    n.btc -= qty;
    n.lockedBtc += qty;
  }
  return { kind: 'open', balances: n, order: { side, type: req.type, qtyBtc: qty, price, lockedUsdt, lockedBtc } };
}

export function cancelOrder(b: Balances, o: OpenOrder): Balances {
  return { ...b, usdt: b.usdt + o.lockedUsdt, lockedUsdt: b.lockedUsdt - o.lockedUsdt, btc: b.btc + o.lockedBtc, lockedBtc: b.lockedBtc - o.lockedBtc };
}

/** Would this open order have executed while the market traded between `low` and `high`? Returns the fill price. */
export function triggerPrice(o: Pick<OpenOrder, 'side' | 'type' | 'price'>, low: number, high: number): number | null {
  if (o.type === 'LIMIT') {
    if (o.side === 'BUY' && low <= o.price) return o.price;
    if (o.side === 'SELL' && high >= o.price) return o.price;
  } else {
    if (o.side === 'SELL' && low <= o.price) return o.price;
    if (o.side === 'BUY' && high >= o.price) return o.price;
  }
  return null;
}

/** Fill an open order whose price was reached. A stop-buy that would cost more than reserved fills a smaller size. */
export function fillOpenOrder(b: Balances, o: OpenOrder, price: number) {
  let qty = o.qtyBtc;
  if (o.side === 'BUY') qty = Math.min(qty, round8(o.lockedUsdt / (price * (1 + FEE_RATE))));
  return applyFill(b, o.side, qty, price, { usdt: o.lockedUsdt, btc: o.lockedBtc });
}
