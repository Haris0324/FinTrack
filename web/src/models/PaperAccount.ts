import mongoose from 'mongoose';

/** Demo spot account (paper trading) — no real money. One per user. cashUsd = free USDT. */
const PaperAccountSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    startingBalanceUsd: { type: Number, default: 10000 },
    cashUsd: { type: Number, default: 10000 },
    btc: { type: Number, default: 0 }, // free BTC
    lockedUsd: { type: Number, default: 0 }, // USDT reserved by open buy orders
    lockedBtc: { type: Number, default: 0 }, // BTC reserved by open sell orders
    costBasisUsd: { type: Number, default: 0 }, // total USD paid for the BTC currently held
    realizedPnlUsd: { type: Number, default: 0 },
    feesPaidUsd: { type: Number, default: 0 },
    resetCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export default mongoose.models.PaperAccount || mongoose.model('PaperAccount', PaperAccountSchema);
