const mongoose = require('mongoose');

const reportSchema = new mongoose.Schema(
  {
    story: { type: mongoose.Schema.Types.ObjectId, ref: 'Story', required: true, index: true },
    reporter: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    reason: { type: String, enum: ['sexual_content', 'hateful_or_abusive', 'copyright', 'spam', 'other'], required: true },
    status: { type: String, enum: ['open', 'dismissed', 'actioned'], default: 'open' },
  },
  { timestamps: true }
);

// One report per reader per book.
reportSchema.index({ story: 1, reporter: 1 }, { unique: true });

module.exports = mongoose.model('StoryReport', reportSchema);