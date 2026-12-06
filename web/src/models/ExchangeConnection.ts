import mongoose from 'mongoose';

/** A user's linked exchange account. API key + secret are AES-256-GCM encrypted. */
const ExchangeConnectionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    exchange: { type: String, enum: ['binance'], default: 'binance' },
    environment: { type: String, enum: ['testnet', 'live'], required: true },
    label: { type: String, default: '' },
    apiKeyEnc: { type: String, required: true },
    apiSecretEnc: { type: String, required: true },
    apiKeyHint: { type: String, default: '' }, // last 4 characters only
    canTrade: { type: Boolean, default: false },
    ipRestricted: { type: Boolean, default: null },
    accountType: { type: String, default: '' },
    status: { type: String, enum: ['active', 'error'], default: 'active' },
    lastError: { type: String, default: '' },
    lastVerifiedAt: { type: Date },
    lastUsedAt: { type: Date },
  },
  { timestamps: true }
);

ExchangeConnectionSchema.index({ userId: 1, exchange: 1, environment: 1 }, { unique: true });

export default mongoose.models.ExchangeConnection ||
  mongoose.model('ExchangeConnection', ExchangeConnectionSchema);
