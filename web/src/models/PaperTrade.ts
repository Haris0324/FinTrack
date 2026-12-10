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
    market: { type: String, enum: ['SPOT', 'FUTURES'], default: 'SPOT' },
    positionId: { type: String, default: null },
    positionSide: { type: String, enum: ['LONG', 'SHORT', null], default: null },
    leverage: { type: Number, default: null },
    action: { type: String, default: null }, // futures: OPEN | CLOSE
    closeReason: { type: String, default: null }, // MANUAL | TAKE_PROFIT | STOP_LOSS | LIQUIDATION
    orderId: { type: String, default: null },
    signal: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

PaperTradeSchema.index({ userId: 1, createdAt: -1 });

export default mongoose.models.PaperTrade || mongoose.model('PaperTrade', PaperTradeSchema);
