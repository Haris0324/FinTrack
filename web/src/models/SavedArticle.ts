import mongoose from 'mongoose';

/** Snapshot of a news item + its prediction, kept after the 24 h news purge. */
const SavedArticleSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    articleId: { type: String, required: true },
    title: { type: String, required: true },
    link: { type: String, default: '' },
    source: { type: String, default: '' },
    sentiment: { type: String, default: '' },
    predictedDirection: { type: String, default: '' },
    estimatedPriceChangePct: { type: String, default: '' },
    impact: { type: String, default: '' },
    priceAtNews: { type: Number, default: null },
    publishedAt: { type: Date },
    note: { type: String, default: '', maxlength: 500 },
    // filled in from the pipeline's 3-hour verification when available
    actualDirection3h: { type: String, default: '' },
    actualReturn3hPct: { type: Number, default: null },
  },
  { timestamps: true }
);

SavedArticleSchema.index({ userId: 1, articleId: 1 }, { unique: true });

export default mongoose.models.SavedArticle || mongoose.model('SavedArticle', SavedArticleSchema);
