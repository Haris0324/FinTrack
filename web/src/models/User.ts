import mongoose from 'mongoose';

const UserSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Please provide a name'],
  },
  email: {
    type: String,
    required: [true, 'Please provide an email'],
    unique: true,
  },
  password: {
    type: String,
  },
  role: {
    type: String,
    enum: ['user', 'admin'],
    default: 'user',
  },
  isActive: {
    type: Boolean,
    default: true,
  },
  providers: {
    type: [String],
    default: ['credentials'],
  },
  isVerified: {
    type: Boolean,
    default: false,
  },
  profilePicture: {
    type: String,
    default: "",
  },
  phone: {
    type: String,
    default: "",
  },
  phoneVerified: {
    type: Boolean,
    default: false,
  },
  whatsappOptIn: {
    type: Boolean,
    default: false,
  },
  whatsappFollowedAt: {
    type: Date,
  },
  pushSubscription: {
    type: mongoose.Schema.Types.Mixed,
    default: null,
  },
  notificationPreferences: {
    impactLevels: {
      high: { type: Boolean, default: true },
      medium: { type: Boolean, default: true },
      low: { type: Boolean, default: false },
    },
    channels: {
      webPush: { type: Boolean, default: true },
      email: { type: Boolean, default: true },
      whatsapp: { type: Boolean, default: false },
      priceAlerts: { type: Boolean, default: true },
      weeklyReport: { type: Boolean, default: true },
      newsDigest: { type: Boolean, default: false },
      systemUpdates: { type: Boolean, default: true },
    },
    monitoredTopics: {
      type: [String],
      default: ['Bitcoin', 'Regulation', 'Adoption', 'Market', 'Technology', 'Security'],
    },
    minConfidence: {
      type: Number,
      default: 70,
      min: 50,
      max: 95,
    },
    batchingMode: {
      type: String,
      enum: ['immediate_high_batch_rest', 'all_immediate', 'hourly_digest', 'daily_digest'],
      default: 'immediate_high_batch_rest',
    },
    quietHours: {
      enabled: { type: Boolean, default: false },
      start: { type: String, default: '22:00' },
      end: { type: String, default: '07:00' },
      allowCriticalOverride: { type: Boolean, default: true },
    },
    contentConfig: {
      includeHeadline: { type: Boolean, default: true },
      includeSentiment: { type: Boolean, default: true },
      includePredictedImpact: { type: Boolean, default: true },
      includeConfidence: { type: Boolean, default: true },
    },
  },
  company: {
    type: String,
    default: "",
  },
  position: {
    type: String,
    default: "",
  },
  twoFactorEnabled: {
    type: Boolean,
    default: false,
  },
  twoFactorCode: {
    type: String,
  },
  twoFactorExpires: {
    type: Date,
  }
}, { timestamps: true });

export default mongoose.models.User || mongoose.model('User', UserSchema);
