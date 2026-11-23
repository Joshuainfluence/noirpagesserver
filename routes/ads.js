const express = require('express');
const mongoose = require('mongoose');
const AdClick = require('../models/AdClick');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// POST /api/ads/click  { placement, storyId, chapterOrder }
router.post('/click', requireAuth, async (req, res) => {
  const { placement = 'chapter_end', storyId, chapterOrder } = req.body;
  if (!['chapter_end'].includes(placement)) return res.status(400).json({ message: 'Unknown placement' });

  // Ignore accidental double taps (same user within 5 seconds).
  const recent = await AdClick.findOne({
    user: req.user.id, createdAt: { $gte: new Date(Date.now() - 5000) },
  }).select('_id');
  if (recent) return res.json({ counted: false });

  await AdClick.create({
    user: req.user.id,
    network: 'adsterra',
    placement,
    story: mongoose.isValidObjectId(storyId) ? storyId : undefined,
    chapterOrder: Number.isFinite(Number(chapterOrder)) ? Number(chapterOrder) : undefined,
  });
  res.json({ counted: true });
});

module.exports = router;