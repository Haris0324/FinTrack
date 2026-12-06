import { getServerSession } from 'next-auth/next';
import mongoose from 'mongoose';
import { authOptions } from '@/lib/auth-options';
import connectToDatabase from '@/lib/mongoose';
import ExchangeConnection from '@/models/ExchangeConnection';
import { openSecret } from '@/lib/exchange/secret-box';
import type { Credentials, ExchangeEnvironment } from '@/lib/exchange/binance';

export async function requireUserId(): Promise<string | null> {
  const session = await getServerSession(authOptions);
  const id = (session?.user as any)?.id;
  return typeof id === 'string' && mongoose.isValidObjectId(id) ? id : null;
}

export function liveTradingEnabled(): boolean {
  return process.env.FINTRACK_ENABLE_LIVE_EXCHANGE_TRADING === 'true';
}

/** Per-order cap in quote currency (USDT/USDC ≈ USD). */
export function maxOrderUsd(env: ExchangeEnvironment): number {
  const raw = env === 'live' ? process.env.FINTRACK_MAX_LIVE_ORDER_USD : process.env.FINTRACK_MAX_TESTNET_ORDER_USD;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  return env === 'live' ? 100 : 10000;
}

export async function loadConnection(
  userId: string,
  connectionId: unknown
): Promise<{ conn: any; creds: Credentials; env: ExchangeEnvironment } | null> {
  if (typeof connectionId !== 'string' || !mongoose.isValidObjectId(connectionId)) return null;
  await connectToDatabase();
  const conn = await ExchangeConnection.findOne({ _id: connectionId, userId });
  if (!conn) return null;
  return {
    conn,
    env: conn.environment,
    creds: { apiKey: openSecret(conn.apiKeyEnc), apiSecret: openSecret(conn.apiSecretEnc) },
  };
}

export function publicConnection(c: any) {
  return {
    id: String(c._id),
    exchange: c.exchange,
    environment: c.environment,
    label: c.label,
    apiKeyHint: c.apiKeyHint,
    canTrade: c.canTrade,
    ipRestricted: c.ipRestricted,
    accountType: c.accountType,
    status: c.status,
    lastError: c.lastError,
    lastVerifiedAt: c.lastVerifiedAt,
    createdAt: c.createdAt,
  };
}
