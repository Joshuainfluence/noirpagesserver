const express = require("express");
const mongoose = require('mongoose');
const User = require("../models/User");
const Story = require("../models/Story");
const { requireAuth } = require("../middleware/auth");
const { deleteUserData } = require('../services/deleteUser');
const { publicReview } = require('../services/review');
const router = express.Router();

// GET /api/users/me
router.get("/me", requireAuth, async (req, res) => {
  // const user = await User.findById(req.user.id)
  //   .select('-passwordHash')
  //   .populate('bookmarks', 'title slug coverImageUrl');

  const user = await User.findById(req.user.id).populate(
    "readingHistory.story",
    "title slug coverImageUrl chapterCount",
  );
  res.json(user);
});

// POST /api/users/me/bookmarks/:storyId  (toggle bookmark)
router.post("/me/bookmarks/:storyId", requireAuth, async (req, res) => {
  const user = await User.findById(req.user.id);
  const storyId = req.params.storyId;
  const already = user.bookmarks.some((id) => id.toString() === storyId);

  if (already) {
    user.bookmarks = user.bookmarks.filter((id) => id.toString() !== storyId);
    await Story.findByIdAndUpdate(storyId, { $inc: { bookmarkCount: -1 } });
  } else {
    user.bookmarks.push(storyId);
    await Story.findByIdAndUpdate(storyId, { $inc: { bookmarkCount: 1 } });
  }

  await user.save();
  res.json({ bookmarked: !already, bookmarks: user.bookmarks });
});

// GET /api/users/me/history
// GET /api/users/me/history
router.get('/me/history', requireAuth, async (req, res) => {
  const user = await User.findById(req.user.id).populate({
    path: 'readingHistory.story',
    select: 'title slug coverImageUrl chapterCount',
    match: { isPublished: true, reviewStatus: publicReview },
  });

  // drop entries whose book was deleted, unpublished or hidden, keep one entry per book, newest first
  const seen = new Set();
  const history = (user?.readingHistory || [])
    .filter((h) => {
      if (!h.story || seen.has(String(h.story._id))) return false;
      seen.add(String(h.story._id));
      return true;
    })
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

  res.json(history);
});

// DELETE /api/users/me  (used by the in-app Delete account button)
router.delete('/me', requireAuth, async (req, res) => {
  const user = await User.findById(req.user.id).select('role');
  if (!user) return res.status(404).json({ message: 'Account not found' });
  if (user.role === 'admin') {
    return res.status(403).json({ message: 'Admin accounts must be removed by another admin.' });
  }
  await deleteUserData(req.user.id);
  res.json({ message: 'Account deleted' });
});



// GET /api/users/me/blocked-writers
router.get('/me/blocked-writers', requireAuth, async (req, res) => {
  const user = await User.findById(req.user.id).select('blockedWriters')
    .populate('blockedWriters', 'penName').lean();
  res.json((user?.blockedWriters || []).map((w) => ({ _id: w._id, penName: w.penName || 'Writer' })));
});

// POST /api/users/me/blocked-writers/:writerId   (hide a writer's books)
router.post('/me/blocked-writers/:writerId', requireAuth, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.writerId)) return res.status(400).json({ message: 'Bad id' });
  await User.updateOne({ _id: req.user.id }, { $addToSet: { blockedWriters: req.params.writerId } });
  res.json({ hidden: true });
});

// DELETE /api/users/me/blocked-writers/:writerId   (show them again)
router.delete('/me/blocked-writers/:writerId', requireAuth, async (req, res) => {
  await User.updateOne({ _id: req.user.id }, { $pull: { blockedWriters: req.params.writerId } });
  res.json({ hidden: false });
});

module.exports = router;
