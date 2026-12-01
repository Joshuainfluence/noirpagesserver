const User = require('../models/User');
const Story = require('../models/Story');
const Chapter = require('../models/Chapter');
const CoinTransaction = require('../models/CoinTransaction');
const ChapterUnlock = require('../models/ChapterUnlock');
const AdClick = require('../models/AdClick');
const StoryReport = require('../models/StoryReport');

async function deleteUserData(userId) {
  const user = await User.findById(userId);
  if (!user) return false;

  if (user.bookmarks?.length) {
    await Story.updateMany({ _id: { $in: user.bookmarks } }, { $inc: { bookmarkCount: -1 } });
  }

  // books this user wrote, with their chapters, unlocks and reports
  const bookIds = (await Story.find({ writer: userId }).select('_id')).map((b) => b._id);
  if (bookIds.length) {
    await Promise.all([
      Chapter.deleteMany({ story: { $in: bookIds } }),
      ChapterUnlock.deleteMany({ story: { $in: bookIds } }),
      StoryReport.deleteMany({ story: { $in: bookIds } }),
      Story.deleteMany({ _id: { $in: bookIds } }),
    ]);
  }

  await Promise.all([
    CoinTransaction.deleteMany({ user: userId }),
    ChapterUnlock.deleteMany({ user: userId }),
    AdClick.deleteMany({ user: userId }),
    StoryReport.deleteMany({ reporter: userId }),
    User.updateMany({ blockedWriters: userId }, { $pull: { blockedWriters: userId } }),
  ]);
  await User.deleteOne({ _id: userId });
  return true;
}

module.exports = { deleteUserData };