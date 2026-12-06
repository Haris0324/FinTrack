import mongoose from 'mongoose';

/** User-defined "notify me when BTC crosses X" alert. Checked by the pipeline and on page load. */
const PriceTargetSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    direction: { type: String, enum: ['above', 'below'], required: true },
    targetPrice: { type: Number, required: true, min: 1 },
    priceAtCreation: { type: Number, default: null },
    note: { type: String, default: '', maxlength: 120 },
    status: { type: String, enum: ['active', 'triggered', 'cancelled'], default: 'active', index: true },
    triggeredAt: { type: Date },
    triggeredPrice: { type: Number },
  },
  { timestamps: true }
);

export default mongoose.models.PriceTarget || mongoose.model('PriceTarget', PriceTargetSchema);
