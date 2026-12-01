const express = require('express');
const mongoose = require('mongoose');
const Story = require('../models/Story');
const StoryReport = require('../models/StoryReport');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();
const REASONS = ['sexual_content', 'hateful_or_abusive', 'copyright', 'spam', 'other'];

// POST /api/reports  { storyId, reason }
router.post('/', requireAuth, async (req, res) => {
  const { storyId, reason } = req.body;
  if (!mongoose.isValidObjectId(storyId)) return res.status(400).json({ message: 'Bad book id' });
  if (!REASONS.includes(reason)) return res.status(400).json({ message: 'Choose a reason' });
  if (!(await Story.exists({ _id: storyId }))) return res.status(404).json({ message: 'Book not found' });
  try {
    await StoryReport.create({ story: storyId, reporter: req.user.id, reason });
  } catch (err) {
    if (err.code !== 11000) throw err; // already reported by this reader
  }
  res.json({ reported: true });
});

module.exports = router;