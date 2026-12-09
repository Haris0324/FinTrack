import mongoose from 'mongoose';

const PaperTradeSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    side: { type: String, enum: ['BUY', 'SELL'], required: true },
    btcQty: { type: Number, required: true },
    priceUsd: { type: Number, required: true },
    notionalUsd: { type: Number, required: true },
    feeUsd: { type: Number, default: 0 },
    realizedPnlUsd: { type: Number, default: 0 },
    priceSource: { type: String, default: '' },
    followedSignal: { type: Boolean, default: false },
    orderType: { type: String, enum: ['MARKET', 'LIMIT', 'STOP'], default: 'MARKET' },
    orderId: { type: String, default: null },
    signal: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

PaperTradeSchema.index({ userId: 1, createdAt: -1 });

export default mongoose.models.PaperTrade || mongoose.model('PaperTrade', PaperTradeSchema);
