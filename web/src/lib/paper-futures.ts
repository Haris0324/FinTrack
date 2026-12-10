/**
 * Demo USDT-margined BTCUSDT perpetual futures (no real money), sharing the paper account's USDT wallet
 * with the spot section. Pure functions, unit-tested in tests/paper-futures.test.ts.
 *
 * Works like an exchange's demo futures account, isolated margin:
 *  - open LONG or SHORT with leverage 1-125x; margin = notional / leverage, taken from free USDT
 *  - several positions can be open at once, each with its own margin, TP and SL
 *  - unrealized PnL: LONG (mark - entry) x qty, SHORT (entry - mark) x qty; ROE = PnL / margin
 *  - take-profit / stop-loss close the position at their price when the real market reaches it
 *  - a position is liquidated (its margin is lost) when the market reaches its liquidation price
 *  - fees: 0.05 % taker (market), 0.02 % maker (resting limit), charged on notional when opening and closing
 */

export const FUT_TAKER_FEE = 0.0005;
export const FUT_MAKER_FEE = 0.0002;
export const MAINT_MARGIN_RATE = 0.004;
export const MAX_LEVERAGE = 125;
export const MIN_FUT_NOTIONAL = 10;

export type PosSide = 'LONG' | 'SHORT';
export type Position = {
  side: PosSide;
  qtyBtc: number;
  entryPrice: number;
  leverage: number;
  marginUsd: number;
  takeProfit?: number | null;
  stopLoss?: number | null;
};

export class FuturesError extends Error {}

const r8 = (n: number) => Math.round(n * 1e8) / 1e8;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function liquidationPrice(p: Pick<Position, 'side' | 'entryPrice' | 'leverage'>): number {
  const f = 1 / p.leverage - MAINT_MARGIN_RATE;
  return r2(p.side === 'LONG' ? p.entryPrice * (1 - f) : p.entryPrice * (1 + f));
}

export function unrealizedPnl(p: Pick<Position, 'side' | 'qtyBtc' | 'entryPrice'>, mark: number): number {
  return (p.side === 'LONG' ? mark - p.entryPrice : p.entryPrice - mark) * p.qtyBtc;
}

export function roePct(p: Position, mark: number): number {
  return p.marginUsd > 0 ? (unrealizedPnl(p, mark) / p.marginUsd) * 100 : 0;
}

export function validateTpSl(side: PosSide, ref: number, tp?: number | null, sl?: number | null, liq?: number) {
  if (tp != null) {
    if (!(tp > 0)) throw new FuturesError('Take-profit must be a positive price.');
    if (side === 'LONG' && tp <= ref) throw new FuturesError('For a long, take-profit must be above the entry/mark price.');
    if (side === 'SHORT' && tp >= ref) throw new FuturesError('For a short, take-profit must be below the entry/mark price.');
  }
  if (sl != null) {
    if (!(sl > 0)) throw new FuturesError('Stop-loss must be a positive price.');
    if (side === 'LONG' && sl >= ref) throw new FuturesError('For a long, stop-loss must be below the entry/mark price.');
    if (side === 'SHORT' && sl <= ref) throw new FuturesError('For a short, stop-loss must be above the entry/mark price.');
    if (liq !== undefined && ((side === 'LONG' && sl <= liq) || (side === 'SHORT' && sl >= liq)))
      throw new FuturesError(`Stop-loss is past the liquidation price ($${liq.toLocaleString()}); the position would be liquidated first.`);
  }
}

export type OpenRequest = {
  side: PosSide;
  leverage: number;
  marginUsd: number;
  price: number; // fill price (market) or limit price
  maker?: boolean;
  takeProfit?: number | null;
  stopLoss?: number | null;
};

/** Size a new position from its margin and leverage. Returns the position and the USDT to take (margin + fee). */
export function openPosition(freeUsdt: number, req: OpenRequest): { position: Position; costUsd: number; feeUsd: number } {
  const lev = Math.round(Number(req.leverage));
  if (!(lev >= 1 && lev <= MAX_LEVERAGE)) throw new FuturesError(`Leverage must be between 1x and ${MAX_LEVERAGE}x.`);
  const margin = Number(req.marginUsd);
  if (!(margin > 0)) throw new FuturesError('Enter the margin (USDT) for this position.');
  if (!(req.price > 0)) throw new FuturesError('Live BTC price unavailable.');
  const notional = margin * lev;
  if (notional < MIN_FUT_NOTIONAL) throw new FuturesError(`Minimum position size is $${MIN_FUT_NOTIONAL} (margin x leverage).`);
  const fee = notional * (req.maker ? FUT_MAKER_FEE : FUT_TAKER_FEE);
  const cost = margin + fee;
  if (cost > freeUsdt + 1e-9) throw new FuturesError(`Insufficient USDT: need ${cost.toFixed(2)} (margin + fee), free ${freeUsdt.toFixed(2)}.`);
  const position: Position = {
    side: req.side === 'SHORT' ? 'SHORT' : 'LONG',
    qtyBtc: r8(notional / req.price),
    entryPrice: req.price,
    leverage: lev,
    marginUsd: margin,
    takeProfit: req.takeProfit ?? null,
    stopLoss: req.stopLoss ?? null,
  };
  validateTpSl(position.side, req.price, position.takeProfit, position.stopLoss, liquidationPrice(position));
  return { position, costUsd: cost, feeUsd: fee };
}

/** Close `fraction` (0-1] of a position at `price`. returnedUsd goes back to free USDT. */
export function closePosition(p: Position, price: number, fraction = 1, maker = false) {
  const f = Math.min(1, Math.max(0, Number(fraction) || 0));
  if (!(f > 0)) throw new FuturesError('Choose how much of the position to close.');
  const qty = f >= 0.9999 ? p.qtyBtc : r8(p.qtyBtc * f);
  const part = f >= 0.9999 ? 1 : f; // margin is released in the requested proportion
  const pnl = unrealizedPnl({ ...p, qtyBtc: qty }, price);
  const fee = qty * price * (maker ? FUT_MAKER_FEE : FUT_TAKER_FEE);
  const margin = p.marginUsd * part;
  const returned = Math.max(0, margin + pnl - fee);
  const rest: Position | null = part >= 0.9999 ? null : { ...p, qtyBtc: r8(p.qtyBtc - qty), marginUsd: p.marginUsd - margin };
  return { qtyBtc: qty, realizedPnlUsd: pnl - fee, feeUsd: fee, marginReleasedUsd: margin, returnedUsd: returned, remaining: rest };
}

export type TriggerReason = 'TAKE_PROFIT' | 'STOP_LOSS' | 'LIQUIDATION';

/**
 * Did the market (one bar, low..high) hit this position's SL, liquidation or TP? Adverse levels are
 * checked first, so a bar that touches both sides is treated conservatively, like a real fill would be.
 */
export function checkTriggers(p: Position, low: number, high: number): { reason: TriggerReason; price: number } | null {
  const liq = liquidationPrice(p);
  if (p.side === 'LONG') {
    if (p.stopLoss != null && low <= p.stopLoss && p.stopLoss > liq) return { reason: 'STOP_LOSS', price: p.stopLoss };
    if (low <= liq) return { reason: 'LIQUIDATION', price: liq };
    if (p.takeProfit != null && high >= p.takeProfit) return { reason: 'TAKE_PROFIT', price: p.takeProfit };
  } else {
    if (p.stopLoss != null && high >= p.stopLoss && p.stopLoss < liq) return { reason: 'STOP_LOSS', price: p.stopLoss };
    if (high >= liq) return { reason: 'LIQUIDATION', price: liq };
    if (p.takeProfit != null && low <= p.takeProfit) return { reason: 'TAKE_PROFIT', price: p.takeProfit };
  }
  return null;
}

/** A resting futures limit order opens when the market trades through its price. */
export function limitReached(side: PosSide, limit: number, low: number, high: number): boolean {
  return side === 'LONG' ? low <= limit : high >= limit;
}

/** A limit at or better than the market fills at once (taker), like an exchange. */
export function limitIsMarketable(side: PosSide, limit: number, mark: number): boolean {
  return side === 'LONG' ? limit >= mark : limit <= mark;
}
