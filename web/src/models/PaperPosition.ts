import mongoose from 'mongoose';

/** Open / closed demo futures positions (BTCUSDT perpetual, isolated margin). Shares the paper account's USDT. */
const PaperPositionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    side: { type: String, enum: ['LONG', 'SHORT'], required: true },
    qtyBtc: { type: Number, required: true },
    entryPrice: { type: Number, required: true },
    leverage: { type: Number, required: true },
    marginUsd: { type: Number, required: true },
    takeProfit: { type: Number, default: null },
    stopLoss: { type: Number, default: null },
    status: { type: String, enum: ['OPEN', 'CLOSED'], default: 'OPEN', index: true },
    realizedPnlUsd: { type: Number, default: 0 }, // includes fees, summed over partial closes
    feesPaidUsd: { type: Number, default: 0 },
    closePrice: { type: Number, default: null },
    closeReason: { type: String, default: null }, // MANUAL | TAKE_PROFIT | STOP_LOSS | LIQUIDATION
    closedAt: { type: Date, default: null },
    lastCheckedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true }
);

PaperPositionSchema.index({ userId: 1, status: 1, createdAt: -1 });

export default mongoose.models.PaperPosition || mongoose.model('PaperPosition', PaperPositionSchema);
