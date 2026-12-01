const express = require('express');
const mongoose = require('mongoose');
const User = require('../models/User');
const Story = require('../models/Story');
const Chapter = require('../models/Chapter');
const StoryReport = require('../models/StoryReport');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { recountChapters } = require('../services/review');

const router = express.Router();
router.use(requireAuth, requireAdmin);

router.param('id', (req, res, next, id) =>
  mongoose.isValidObjectId(id) ? next() : res.status(400).json({ message: 'Bad id' })
);

const needNote = (req, res) => {
  const note = String(req.body.note || '').trim().slice(0, 500);
  if (!note) res.status(400).json({ message: 'Write a short note so the writer knows what to change' });
  return note;
};

// GET /api/admin/review  (everything waiting for a decision)
router.get('/', async (req, res) => {
  const [writers, stories, chapters, reports] = await Promise.all([
    User.find({ writerStatus: 'pending' }).sort({ updatedAt: 1 })
      .select('email displayName penName writerBio updatedAt').lean(),
    Story.find({ reviewStatus: 'pending' }).sort({ updatedAt: 1 })
      .select('title authorPenName synopsis updatedAt writer').populate('writer', 'email').lean(),
    Chapter.find({ reviewStatus: 'pending' }).sort({ updatedAt: 1 })
      .select('title order wordCount story updatedAt').populate('story', 'title authorPenName reviewStatus').lean(),
    StoryReport.find({ status: 'open' }).sort({ createdAt: 1 })
      .populate('story', 'title authorPenName isPublished').populate('reporter', 'email').lean(),
  ]);
  res.json({
    writers,
    stories,
    // a chapter inside a book that is itself pending is reviewed together with the book
    chapters: chapters.filter((c) => c.story && c.story.reviewStatus !== 'pending'),
    reports: reports.filter((r) => r.story),
  });
});

// ---- books ----
router.get('/story/:id', async (req, res) => {
  const story = await Story.findById(req.params.id).populate('writer', 'email displayName penName').lean();
  if (!story) return res.status(404).json({ message: 'Book not found' });
  const chapters = await Chapter.find({ story: story._id }).sort({ order: 1 }).lean();
  res.json({ story, chapters });
});

router.post('/story/:id/approve', async (req, res) => {
  const story = await Story.findById(req.params.id);
  if (!story) return res.status(404).json({ message: 'Book not found' });
  story.reviewStatus = 'approved';
  story.reviewNote = '';
  story.isPublished = true;
  await story.save();
  if (req.body.approveChapters !== false) {
    await Chapter.updateMany({ story: story._id, reviewStatus: 'pending' }, { reviewStatus: 'approved', reviewNote: '' });
  }
  res.json({ chapterCount: await recountChapters(story._id) });
});

router.post('/story/:id/reject', async (req, res) => {
  const note = needNote(req, res);
  if (!note) return;
  const story = await Story.findById(req.params.id);
  if (!story) return res.status(404).json({ message: 'Book not found' });
  story.reviewStatus = 'rejected';
  story.reviewNote = note;
  story.isPublished = false;
  await story.save();
  await Chapter.updateMany({ story: story._id, reviewStatus: 'pending' }, { reviewStatus: 'draft' });
  res.json({ reviewStatus: 'rejected' });
});

// ---- chapters ----
router.get('/chapter/:id', async (req, res) => {
  const chapter = await Chapter.findById(req.params.id).populate('story', 'title authorPenName').lean();
  if (!chapter) return res.status(404).json({ message: 'Chapter not found' });
  res.json({ chapter });
});

router.post('/chapter/:id/approve', async (req, res) => {
  const chapter = await Chapter.findById(req.params.id);
  if (!chapter) return res.status(404).json({ message: 'Chapter not found' });
  const story = await Story.findById(chapter.story).select('reviewStatus');
  if (!story || story.reviewStatus !== 'approved') {
    return res.status(409).json({ message: 'Approve the book first' });
  }
  chapter.reviewStatus = 'approved';
  chapter.reviewNote = '';
  await chapter.save();
  res.json({ chapterCount: await recountChapters(chapter.story) });
});

router.post('/chapter/:id/reject', async (req, res) => {
  const note = needNote(req, res);
  if (!note) return;
  const chapter = await Chapter.findById(req.params.id);
  if (!chapter) return res.status(404).json({ message: 'Chapter not found' });
  chapter.reviewStatus = 'rejected';
  chapter.reviewNote = note;
  await chapter.save();
  await recountChapters(chapter.story);
  res.json({ reviewStatus: 'rejected' });
});

// ---- writers ----
router.post('/writer/:id/approve', async (req, res) => {
  const user = await User.findByIdAndUpdate(req.params.id, { writerStatus: 'approved', writerNote: '' }, { new: true });
  if (!user) return res.status(404).json({ message: 'User not found' });
  res.json({ writerStatus: user.writerStatus });
});

router.post('/writer/:id/reject', async (req, res) => {
  const note = needNote(req, res);
  if (!note) return;
  const user = await User.findByIdAndUpdate(req.params.id, { writerStatus: 'rejected', writerNote: note }, { new: true });
  if (!user) return res.status(404).json({ message: 'User not found' });
  res.json({ writerStatus: user.writerStatus });
});

// Removes writer access and hides all of that writer's books.
router.post('/writer/:id/revoke', async (req, res) => {
  const user = await User.findByIdAndUpdate(
    req.params.id, { writerStatus: 'rejected', writerNote: 'Writer access was removed.' }, { new: true }
  );
  if (!user) return res.status(404).json({ message: 'User not found' });
  await Story.updateMany({ writer: user._id }, { isPublished: false });
  res.json({ writerStatus: user.writerStatus });
});

// ---- reader reports ----
router.post('/reports/:id/resolve', async (req, res) => {
  const report = await StoryReport.findById(req.params.id);
  if (!report) return res.status(404).json({ message: 'Report not found' });

  if (req.body.action === 'unpublish') {
    const story = await Story.findById(report.story);
    if (story) {
      story.isPublished = false;
      if (story.source === 'writer') {
        story.reviewStatus = 'rejected';
        story.reviewNote = 'Removed after a reader report.';
      }
      await story.save();
    }
    await StoryReport.updateMany({ story: report.story, status: 'open' }, { status: 'actioned' });
  } else {
    report.status = 'dismissed';
    await report.save();
  }
  res.json({ status: report.status });
});

module.exports = router;