const express = require('express');
const mongoose = require('mongoose');
const crypto = require('crypto');
const User = require('../models/User');
const Story = require('../models/Story');
const Chapter = require('../models/Chapter');
const ChapterUnlock = require('../models/ChapterUnlock');
const StoryReport = require('../models/StoryReport');
const { requireAuth } = require('../middleware/auth');
const { recountChapters } = require('../services/review');

const router = express.Router();

const TERMS_VERSION = '2026-11';
const MAX_OPEN_BOOKS = 5;
const CATEGORIES = ['dark romance', 'twisted love', 'mafia', 'forbidden'];

const cleanCategories = (list) =>
  Array.isArray(list) ? list.map((c) => String(c).toLowerCase()).filter((c) => CATEGORIES.includes(c)) : [];
const cleanTags = (list) =>
  Array.isArray(list) ? list.map((t) => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 8) : [];

function makeSlug(title) {
  const base = String(title).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'book';
  return `${base}-${crypto.randomBytes(3).toString('hex')}`;
}

async function loadWriter(req, res, next) {
  const user = await User.findById(req.user.id).select('-passwordHash');
  if (!user) return res.status(404).json({ message: 'Account not found' });
  req.writer = user;
  next();
}

function approvedOnly(req, res, next) {
  if (req.writer.writerStatus !== 'approved') {
    return res.status(403).json({ message: 'Your writer account is not approved yet' });
  }
  next();
}

async function ownStory(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Bad id' });
    return null;
  }
  const story = await Story.findOne({ _id: req.params.id, writer: req.user.id });
  if (!story) res.status(404).json({ message: 'Book not found' });
  return story;
}

async function ownChapter(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(400).json({ message: 'Bad id' });
    return null;
  }
  const chapter = await Chapter.findById(req.params.id);
  const story = chapter ? await Story.findOne({ _id: chapter.story, writer: req.user.id }) : null;
  if (!chapter || !story) {
    res.status(404).json({ message: 'Chapter not found' });
    return null;
  }
  return { chapter, story };
}

router.use(requireAuth, loadWriter);

// GET /api/writer/me
router.get('/me', (req, res) => {
  const w = req.writer;
  res.json({
    writerStatus: w.writerStatus,
    penName: w.penName || '',
    writerBio: w.writerBio || '',
    writerNote: w.writerNote || '',
    termsVersion: TERMS_VERSION,
  });
});

// POST /api/writer/apply  { penName, bio, acceptTerms }
router.post('/apply', async (req, res) => {
  if (!['none', 'rejected'].includes(req.writer.writerStatus)) {
    return res.status(409).json({ message: 'You already have a writer application' });
  }
  const penName = String(req.body.penName || '').trim();
  if (penName.length < 2 || penName.length > 40) {
    return res.status(400).json({ message: 'Pen name must be 2 to 40 characters' });
  }
  if (req.body.acceptTerms !== true) {
    return res.status(400).json({ message: 'You must accept the Terms of Use and content rules to apply' });
  }
  req.writer.writerStatus = 'pending';
  req.writer.penName = penName;
  req.writer.writerBio = String(req.body.bio || '').trim().slice(0, 500);
  req.writer.writerNote = '';
  req.writer.writerTermsAcceptedAt = new Date();
  req.writer.writerTermsVersion = TERMS_VERSION;
  await req.writer.save();
  res.json({ writerStatus: 'pending' });
});

// GET /api/writer/stories
router.get('/stories', approvedOnly, async (req, res) => {
  const stories = await Story.find({ writer: req.user.id })
    .sort({ updatedAt: -1 }).select('title slug reviewStatus reviewNote chapterCount updatedAt').lean();
  const stats = await Chapter.aggregate([
    { $match: { story: { $in: stories.map((s) => s._id) } } },
    { $group: { _id: { story: '$story', status: '$reviewStatus' }, n: { $sum: 1 } } },
  ]);
  const byStory = {};
  for (const row of stats) {
    byStory[row._id.story] = byStory[row._id.story] || {};
    byStory[row._id.story][row._id.status || 'approved'] = row.n;
  }
  res.json(stories.map((s) => ({ ...s, chapterStats: byStory[s._id] || {} })));
});

// POST /api/writer/stories  { title, synopsis, tags, categories }
router.post('/stories', approvedOnly, async (req, res) => {
  const open = await Story.countDocuments({
    writer: req.user.id, reviewStatus: { $in: ['draft', 'pending', 'rejected'] },
  });
  if (open >= MAX_OPEN_BOOKS) {
    return res.status(409).json({ message: `You can have up to ${MAX_OPEN_BOOKS} books waiting for review at a time` });
  }
  const title = String(req.body.title || '').trim();
  const synopsis = String(req.body.synopsis || '').trim();
  if (title.length < 3 || title.length > 100) return res.status(400).json({ message: 'Title must be 3 to 100 characters' });
  if (synopsis.length < 20 || synopsis.length > 1500) return res.status(400).json({ message: 'The summary must be 20 to 1500 characters' });

  const story = await Story.create({
    title, slug: makeSlug(title), synopsis,
    authorPenName: req.writer.penName,
    tags: cleanTags(req.body.tags), categories: cleanCategories(req.body.categories),
    source: 'writer', writer: req.user.id, createdBy: req.user.id,
    reviewStatus: 'draft', isPublished: false, rating: 0, status: 'ongoing', chapterCount: 0,
  });
  res.status(201).json(story);
});

// GET /api/writer/stories/:id
router.get('/stories/:id', approvedOnly, async (req, res) => {
  const story = await ownStory(req, res);
  if (!story) return;
  const chapters = await Chapter.find({ story: story._id }).sort({ order: 1 })
    .select('order title reviewStatus reviewNote wordCount').lean();
  res.json({ story, chapters });
});

// PATCH /api/writer/stories/:id  (only while the book is a draft or was sent back)
router.patch('/stories/:id', approvedOnly, async (req, res) => {
  const story = await ownStory(req, res);
  if (!story) return;
  if (!['draft', 'rejected'].includes(story.reviewStatus)) {
    return res.status(409).json({ message: 'This book is in review or published, so its details are locked. You can still add chapters.' });
  }
  if (req.body.title !== undefined) {
    const title = String(req.body.title).trim();
    if (title.length < 3 || title.length > 100) return res.status(400).json({ message: 'Title must be 3 to 100 characters' });
    story.title = title;
  }
  if (req.body.synopsis !== undefined) {
    const synopsis = String(req.body.synopsis).trim();
    if (synopsis.length < 20 || synopsis.length > 1500) return res.status(400).json({ message: 'The summary must be 20 to 1500 characters' });
    story.synopsis = synopsis;
  }
  if (req.body.tags !== undefined) story.tags = cleanTags(req.body.tags);
  if (req.body.categories !== undefined) story.categories = cleanCategories(req.body.categories);
  await story.save();
  res.json(story);
});

// DELETE /api/writer/stories/:id
router.delete('/stories/:id', approvedOnly, async (req, res) => {
  const story = await ownStory(req, res);
  if (!story) return;
  await Promise.all([
    Chapter.deleteMany({ story: story._id }),
    ChapterUnlock.deleteMany({ story: story._id }),
    StoryReport.deleteMany({ story: story._id }),
  ]);
  await story.deleteOne();
  res.json({ message: 'Book deleted' });
});

// POST /api/writer/stories/:id/submit  (sends the book and all its unsent chapters to the admin)
router.post('/stories/:id/submit', approvedOnly, async (req, res) => {
  const story = await ownStory(req, res);
  if (!story) return;
  if (!['draft', 'rejected'].includes(story.reviewStatus)) {
    return res.status(409).json({ message: 'This book has already been sent' });
  }
  if ((await Chapter.countDocuments({ story: story._id })) < 1) {
    return res.status(400).json({ message: 'Add at least one chapter first' });
  }
  story.reviewStatus = 'pending';
  story.reviewNote = '';
  await story.save();
  await Chapter.updateMany(
    { story: story._id, reviewStatus: { $in: ['draft', 'rejected'] } },
    { reviewStatus: 'pending', reviewNote: '' }
  );
  res.json({ reviewStatus: 'pending' });
});

// POST /api/writer/stories/:id/chapters  { title, content }
router.post('/stories/:id/chapters', approvedOnly, async (req, res) => {
  const story = await ownStory(req, res);
  if (!story) return;
  const title = String(req.body.title || '').trim();
  const content = String(req.body.content || '').trim();
  if (title.length < 1 || title.length > 120) return res.status(400).json({ message: 'Chapter title must be 1 to 120 characters' });
  if (content.length < 300 || content.length > 60000) return res.status(400).json({ message: 'A chapter must be 300 to 60,000 characters long' });
  if ((await Chapter.countDocuments({ story: story._id })) >= 200) {
    return res.status(409).json({ message: 'A book can have up to 200 chapters' });
  }
  const last = await Chapter.findOne({ story: story._id }).sort({ order: -1 }).select('order');
  const chapter = await Chapter.create({
    story: story._id, order: (last?.order || 0) + 1, title, content,
    wordCount: content.split(/\s+/).length, reviewStatus: 'draft', isPublished: true,
  });
  res.status(201).json({ chapter, storyStatus: story.reviewStatus });
});

// GET /api/writer/chapters/:id
router.get('/chapters/:id', approvedOnly, async (req, res) => {
  const owned = await ownChapter(req, res);
  if (!owned) return;
  res.json({ chapter: owned.chapter, storyStatus: owned.story.reviewStatus });
});

// PATCH /api/writer/chapters/:id  (only while the chapter is a draft or was sent back)
router.patch('/chapters/:id', approvedOnly, async (req, res) => {
  const owned = await ownChapter(req, res);
  if (!owned) return;
  const { chapter } = owned;
  if (!['draft', 'rejected'].includes(chapter.reviewStatus)) {
    return res.status(409).json({ message: 'This chapter is in review or published and cannot be edited. Delete it and add it again if it needs changes.' });
  }
  if (req.body.title !== undefined) {
    const title = String(req.body.title).trim();
    if (title.length < 1 || title.length > 120) return res.status(400).json({ message: 'Chapter title must be 1 to 120 characters' });
    chapter.title = title;
  }
  if (req.body.content !== undefined) {
    const content = String(req.body.content).trim();
    if (content.length < 300 || content.length > 60000) return res.status(400).json({ message: 'A chapter must be 300 to 60,000 characters long' });
    chapter.content = content;
    chapter.wordCount = content.split(/\s+/).length;
  }
  if (chapter.reviewStatus === 'rejected') {
    chapter.reviewStatus = 'draft';
    chapter.reviewNote = '';
  }
  await chapter.save();
  res.json({ chapter, storyStatus: owned.story.reviewStatus });
});

// DELETE /api/writer/chapters/:id
router.delete('/chapters/:id', approvedOnly, async (req, res) => {
  const owned = await ownChapter(req, res);
  if (!owned) return;
  await ChapterUnlock.deleteMany({ chapter: owned.chapter._id });
  await owned.chapter.deleteOne();
  await recountChapters(owned.story._id);
  res.json({ message: 'Chapter deleted' });
});

// POST /api/writer/chapters/:id/submit  (for chapters added after the book itself was sent)
router.post('/chapters/:id/submit', approvedOnly, async (req, res) => {
  const owned = await ownChapter(req, res);
  if (!owned) return;
  if (!['draft', 'rejected'].includes(owned.chapter.reviewStatus)) {
    return res.status(409).json({ message: 'This chapter has already been sent' });
  }
  if (!['pending', 'approved'].includes(owned.story.reviewStatus)) {
    return res.status(409).json({ message: 'Send the whole book for review first' });
  }
  owned.chapter.reviewStatus = 'pending';
  owned.chapter.reviewNote = '';
  await owned.chapter.save();
  res.json({ reviewStatus: 'pending' });
});

module.exports = router;