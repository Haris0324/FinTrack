import mongoose from 'mongoose';

const AlertNotificationSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    index: true,
    required: false,
  },
  articleId: {
    type: String,
    index: true,
  },
  title: {
    type: String,
    required: true,
  },
  source: {
    type: String,
    default: 'FinTrack Intelligence',
  },
  link: {
    type: String,
    default: '',
  },
  sentiment: {
    type: String,
    default: 'NEUTRAL',
  },
  confidence: {
    type: Number,
    default: 80,
  },
  predictedDirection: {
    type: String,
    default: 'NEUTRAL',
  },
  estimatedPriceChangePct: {
    type: String,
    default: '0.00%',
  },
  impactLevel: {
    type: String,
    enum: ['HIGH IMPACT', 'MEDIUM IMPACT', 'LOW IMPACT'],
    default: 'MEDIUM IMPACT',
  },
  priority: {
    type: String,
    enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'],
    default: 'MEDIUM',
  },
  topic: {
    type: String,
    default: 'Market',
  },
  watchKeyword: {
    type: String,
    default: '',
  },
  channelsDispatched: {
    type: [String],
    default: [],
  },
  deliveryMode: {
    type: String,
    enum: ['immediate', 'batched', 'quiet_queued'],
    default: 'immediate',
  },
  digestSent: {
    type: Boolean,
    default: false,
  },
  isRead: {
    type: Boolean,
    default: false,
  },
  isDismissed: {
    type: Boolean,
    default: false,
  },
  priceAtAlert: {
    type: Number,
    default: null,
  },
  historicalSimilarity: {
    type: String,
    default: '',
  },
  whatsappMessage: {
    type: String,
    default: '',
  },
  publishedAt: {
    type: Date,
    default: Date.now,
  },
}, { timestamps: true });

AlertNotificationSchema.index({ userId: 1, isDismissed: 1, createdAt: -1 });
AlertNotificationSchema.index({ articleId: 1, userId: 1 });

export default mongoose.models.AlertNotification ||
  mongoose.model('AlertNotification', AlertNotificationSchema);
