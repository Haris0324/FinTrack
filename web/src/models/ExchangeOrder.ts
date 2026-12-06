import mongoose from 'mongoose';

/** Every order FinTrack sent to an exchange (audit trail + history UI). */
const ExchangeOrderSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    connectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'ExchangeConnection', required: true },
    exchange: { type: String, default: 'binance' },
    environment: { type: String, enum: ['testnet', 'live'], required: true },
    symbol: { type: String, required: true },
    side: { type: String, enum: ['BUY', 'SELL'], required: true },
    type: { type: String, enum: ['MARKET', 'LIMIT'], required: true },
    requestedQuantity: { type: String, default: '' },
    requestedQuoteQty: { type: String, default: '' },
    limitPrice: { type: String, default: '' },
    clientOrderId: { type: String, required: true, unique: true },
    exchangeOrderId: { type: Number, default: null },
    status: { type: String, default: 'NEW' },
    executedQty: { type: String, default: '0' },
    cummulativeQuoteQty: { type: String, default: '0' },
    avgPrice: { type: Number, default: null },
    commission: { type: [mongoose.Schema.Types.Mixed], default: [] },
    estimatedNotionalUsd: { type: Number, default: null },
    signalContext: { type: mongoose.Schema.Types.Mixed, default: null },
    errorMessage: { type: String, default: '' },
    transactTime: { type: Date },
  },
  { timestamps: true }
);

ExchangeOrderSchema.index({ userId: 1, createdAt: -1 });

export default mongoose.models.ExchangeOrder || mongoose.model('ExchangeOrder', ExchangeOrderSchema);
