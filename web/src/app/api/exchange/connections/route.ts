import { NextResponse, type NextRequest } from 'next/server';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/mongoose';
import ExchangeConnection from '@/models/ExchangeConnection';
import ActivityLog from '@/models/ActivityLog';
import { exchangeEncryptionReady, sealSecret } from '@/lib/exchange/secret-box';
import { accountInfo, apiKeyRestrictions, explainBinanceError, type ExchangeEnvironment } from '@/lib/exchange/binance';
import { liveTradingEnabled, maxOrderUsd, publicConnection, requireUserId } from '@/lib/exchange/access';

export const dynamic = 'force-dynamic';

export async function GET() {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  await connectToDatabase();
  const conns = await ExchangeConnection.find({ userId }).sort({ createdAt: -1 }).lean();
  return NextResponse.json(
    {
      success: true,
      connections: conns.map(publicConnection),
      config: {
        encryptionReady: exchangeEncryptionReady(),
        liveTradingEnabled: liveTradingEnabled(),
        maxOrderUsd: { testnet: maxOrderUsd('testnet'), live: maxOrderUsd('live') },
      },
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

/** Connect (or replace) a Binance account. Keys are verified with Binance before saving. */
export async function POST(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!exchangeEncryptionReady()) {
    return NextResponse.json(
      { error: 'Exchange connections are disabled: the server has no EXCHANGE_ENCRYPTION_KEY configured.' },
      { status: 503 }
    );
  }
  const body = await req.json().catch(() => ({}));
  const environment: ExchangeEnvironment = body?.environment === 'live' ? 'live' : 'testnet';
  const apiKey = String(body?.apiKey || '').trim();
  const apiSecret = String(body?.apiSecret || '').trim();
  const label = String(body?.label || '').trim().slice(0, 40);
  if (!/^[A-Za-z0-9]{20,128}$/.test(apiKey) || !/^[A-Za-z0-9]{20,128}$/.test(apiSecret)) {
    return NextResponse.json({ error: 'Paste the API Key and Secret Key exactly as Binance shows them.' }, { status: 400 });
  }
  const creds = { apiKey, apiSecret };

  let info;
  let restrictions = null;
  try {
    info = await accountInfo(environment, creds);
    restrictions = await apiKeyRestrictions(environment, creds);
  } catch (err) {
    const e = explainBinanceError(err);
    return NextResponse.json({ error: e.error, code: e.code }, { status: e.status });
  }
  if (restrictions?.enableWithdrawals || (environment === 'live' && info.canWithdraw && restrictions === null)) {
    return NextResponse.json(
      {
        error:
          'For your safety FinTrack does not accept API keys that can withdraw funds. In Binance → API Management, edit the key, untick "Enable Withdrawals", then connect again.',
        code: 'WITHDRAW_PERMISSION_NOT_ALLOWED',
      },
      { status: 400 }
    );
  }
  const canTrade = Boolean(info.canTrade && (restrictions ? restrictions.enableSpotAndMarginTrading : true));

  await connectToDatabase();
  const doc = await ExchangeConnection.findOneAndUpdate(
    { userId, exchange: 'binance', environment },
    {
      $set: {
        label: label || (environment === 'live' ? 'Binance' : 'Binance Testnet'),
        apiKeyEnc: sealSecret(apiKey),
        apiSecretEnc: sealSecret(apiSecret),
        apiKeyHint: apiKey.slice(-4),
        canTrade,
        ipRestricted: restrictions ? restrictions.ipRestrict : null,
        accountType: info.accountType || 'SPOT',
        status: 'active',
        lastError: '',
        lastVerifiedAt: new Date(),
      },
    },
    { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
  );

  try {
    await ActivityLog.create({
      userId,
      action: `Connected Binance ${environment} account (key …${apiKey.slice(-4)})`,
      status: 'Success',
      type: 'success',
      ip: req.headers.get('x-forwarded-for') || 'Unknown IP',
    });
  } catch {}

  return NextResponse.json({
    success: true,
    message: canTrade
      ? `Binance ${environment} account connected.`
      : `Connected read-only: this key has no Spot trading permission, so orders cannot be placed.`,
    connection: publicConnection(doc),
    balances: info.balances,
    warnings: [
      ...(environment === 'live' && restrictions && !restrictions.ipRestrict
        ? ['This key is not IP-restricted. Binance recommends restricting trading keys to trusted IPs.']
        : []),
    ],
  });
}

export async function DELETE(req: NextRequest) {
  const userId = await requireUserId();
  if (!userId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = req.nextUrl.searchParams.get('id');
  if (!id || !mongoose.isValidObjectId(id)) return NextResponse.json({ error: 'Invalid connection id' }, { status: 400 });
  await connectToDatabase();
  const res = await ExchangeConnection.deleteOne({ _id: id, userId });
  if (!res.deletedCount) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  try {
    await ActivityLog.create({ userId, action: 'Disconnected Binance account (keys deleted)', status: 'Success', type: 'warning', ip: req.headers.get('x-forwarded-for') || 'Unknown IP' });
  } catch {}
  return NextResponse.json({ success: true, message: 'Exchange disconnected and stored keys deleted. You can also delete the key in Binance.' });
}
