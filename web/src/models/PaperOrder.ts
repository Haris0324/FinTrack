import mongoose from 'mongoose';

/** Open / closed limit and stop orders of the demo account (spot, and futures limit opens). */
const PaperOrderSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    market: { type: String, enum: ['SPOT', 'FUTURES'], default: 'SPOT' },
    side: { type: String, enum: ['BUY', 'SELL'], required: true }, // futures: BUY = open long, SELL = open short
    leverage: { type: Number, default: null },
    marginUsd: { type: Number, default: null },
    takeProfit: { type: Number, default: null },
    stopLoss: { type: Number, default: null },
    type: { type: String, enum: ['LIMIT', 'STOP'], required: true },
    qtyBtc: { type: Number, required: true },
    price: { type: Number, required: true }, // limit price or stop trigger
    lockedUsdt: { type: Number, default: 0 },
    lockedBtc: { type: Number, default: 0 },
    status: { type: String, enum: ['OPEN', 'FILLED', 'CANCELED'], default: 'OPEN', index: true },
    filledPrice: { type: Number, default: null },
    filledAt: { type: Date, default: null },
    lastCheckedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true }
);

PaperOrderSchema.index({ userId: 1, status: 1, createdAt: -1 });

export default mongoose.models.PaperOrder || mongoose.model('PaperOrder', PaperOrderSchema);
