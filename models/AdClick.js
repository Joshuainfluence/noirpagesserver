const mongoose = require('mongoose');

const adClickSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    network: { type: String, default: 'adsterra' },
    placement: { type: String, default: 'chapter_end' },
    story: { type: mongoose.Schema.Types.ObjectId, ref: 'Story' },
    chapterOrder: { type: Number },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

adClickSchema.index({ createdAt: -1 });

module.exports = mongoose.model('AdClick', adClickSchema);