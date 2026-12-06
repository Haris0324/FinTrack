import mongoose from 'mongoose';

/** Admin broadcast to users (in-app + optional push / e-mail / WhatsApp Channel). */
const AnnouncementSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, maxlength: 120 },
    body: { type: String, required: true, maxlength: 1000 },
    severity: { type: String, enum: ['info', 'warning', 'critical'], default: 'info' },
    channels: { type: [String], default: ['in_app'] },
    createdBy: { type: String, default: '' },
    stats: {
      recipients: { type: Number, default: 0 },
      push: { type: Number, default: 0 },
      email: { type: Number, default: 0 },
      whatsapp: { type: Boolean, default: false },
    },
  },
  { timestamps: true }
);

export default mongoose.models.Announcement || mongoose.model('Announcement', AnnouncementSchema);
