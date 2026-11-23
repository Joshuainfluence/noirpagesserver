const express = require('express');
const AdClick = require('../models/AdClick');
const { requireAuth, requireAdmin } = require('../middleware/auth');

const router = express.Router();
router.use(requireAuth, requireAdmin);

const DAY = 24 * 3600 * 1000;

// GET /api/admin/reports/ads?days=30
router.get('/ads', async (req, res) => {
  const days = Math.min(365, Math.max(1, parseInt(req.query.days) || 30));
  const since = new Date(Date.now() - days * DAY);
  const startOfToday = new Date();
  startOfToday.setUTCHours(0, 0, 0, 0);
  const inRange = { createdAt: { $gte: since } };

  const [totalAll, today, rangeTotal, uniqueAgg, dailyAgg, topUsers, topStories] = await Promise.all([
    AdClick.countDocuments(),
    AdClick.countDocuments({ createdAt: { $gte: startOfToday } }),
    AdClick.countDocuments(inRange),
    AdClick.aggregate([{ $match: inRange }, { $group: { _id: '$user' } }, { $count: 'n' }]),
    AdClick.aggregate([
      { $match: inRange },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
    ]),
    AdClick.aggregate([
      { $match: inRange },
      { $group: { _id: '$user', count: { $sum: 1 }, last: { $max: '$createdAt' } } },
      { $sort: { count: -1 } },
      { $limit: 10 },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
      { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
      { $project: { count: 1, last: 1, email: '$user.email', displayName: '$user.displayName' } },
    ]),
    AdClick.aggregate([
      { $match: { ...inRange, story: { $exists: true } } },
      { $group: { _id: '$story', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 10 },
      { $lookup: { from: 'stories', localField: '_id', foreignField: '_id', as: 'story' } },
      { $unwind: { path: '$story', preserveNullAndEmptyArrays: true } },
      { $project: { count: 1, title: '$story.title' } },
    ]),
  ]);

  // include days with zero taps so the chart has no gaps
  const byDay = Object.fromEntries(dailyAgg.map((d) => [d._id, d.count]));
  const daily = [];
  for (let i = days - 1; i >= 0; i--) {
    const key = new Date(Date.now() - i * DAY).toISOString().slice(0, 10);
    daily.push({ date: key, count: byDay[key] || 0 });
  }

  res.json({ days, totalAll, today, rangeTotal, uniqueUsers: uniqueAgg[0]?.n || 0, daily, topUsers, topStories });
});

module.exports = router;