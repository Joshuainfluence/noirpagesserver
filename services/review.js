const Chapter = require('../models/Chapter');
const Story = require('../models/Story');

// Review states: draft (writer still working), pending (waiting for the admin), approved, rejected.
const HIDDEN = ['draft', 'pending', 'rejected'];

// Books and chapters from before review existed have no reviewStatus, and $nin matches those too, so old books stay public.
const publicReview = { $nin: HIDDEN };

async function recountChapters(storyId) {
  const count = await Chapter.countDocuments({ story: storyId, isPublished: true, reviewStatus: publicReview });
  await Story.findByIdAndUpdate(storyId, { chapterCount: count });
  return count;
}

module.exports = { HIDDEN, publicReview, recountChapters };