const express = require('express');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const User = require('../models/User');
const CoinTransaction = require('../models/CoinTransaction');
const AdClick = require('../models/AdClick');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { adjustCoins } = require('../services/coins');
const { deleteUserData } = require('../services/deleteUser');

const router = express.Router();
router.use(requireAuth, requireAdmin);

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function checkId(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Bad user id' });
  next();
}

async function otherAdminExists(excludeId) {
  return !!(await User.exists({ role: 'admin', _id: { $ne: excludeId } }));
}

// GET /api/admin/users?q=&role=&page=&limit=
router.get('/', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const filter = {};
  if (req.query.q) {
    const rx = new RegExp(escapeRegex(String(req.query.q)), 'i');
    filter.$or = [{ email: rx }, { displayName: rx }];
  }
  if (['admin', 'reader'].includes(req.query.role)) filter.role = req.query.role;

  const [users, total] = await Promise.all([
    User.find(filter)
      .select('email displayName role authProvider coins writerStatus penName lifetimeCoins createdAt')
      .sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    User.countDocuments(filter),
  ]);

  const clicks = await AdClick.aggregate([
    { $match: { user: { $in: users.map((u) => u._id) } } },
    { $group: { _id: '$user', count: { $sum: 1 } } },
  ]);
  const byUser = Object.fromEntries(clicks.map((c) => [String(c._id), c.count]));

  res.json({
    users: users.map((u) => ({ ...u, adClicks: byUser[String(u._id)] || 0 })),
    total, page, pages: Math.max(1, Math.ceil(total / limit)),
  });
});

// GET /api/admin/users/:id
router.get('/:id', checkId, async (req, res) => {
  const user = await User.findById(req.params.id)
    .select('-passwordHash -readingHistory').populate('bookmarks', 'title').lean();
  if (!user) return res.status(404).json({ message: 'User not found' });

  const [transactions, clickTotal, recentClicks] = await Promise.all([
    CoinTransaction.find({ user: user._id }).sort({ createdAt: -1 }).limit(30)
      .select('type amount balanceAfter note createdAt').lean(),
    AdClick.countDocuments({ user: user._id }),
    AdClick.find({ user: user._id }).sort({ createdAt: -1 }).limit(20).populate('story', 'title').lean(),
  ]);
  res.json({ user, transactions, adClicks: { total: clickTotal, recent: recentClicks } });
});

// POST /api/admin/users
router.post('/', async (req, res) => {
  const { email, password, displayName, role } = req.body;
  if (!EMAIL_RX.test(email || '')) return res.status(400).json({ message: 'Enter a valid email' });
  if (!password || password.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters' });
  if (!displayName || !displayName.trim()) return res.status(400).json({ message: 'Enter a display name' });
  if (await User.exists({ email: email.toLowerCase() })) {
    return res.status(409).json({ message: 'An account with that email already exists' });
  }
  const user = await User.create({
    email, displayName: displayName.trim(), authProvider: 'password',
    passwordHash: await bcrypt.hash(password, 10),
    role: role === 'admin' ? 'admin' : 'reader',
  });
  res.status(201).json({ _id: user._id, email: user.email, displayName: user.displayName, role: user.role });
});

// PATCH /api/admin/users/:id   { displayName, email, role, password }
router.patch('/:id', checkId, async (req, res) => {
  const target = await User.findById(req.params.id);
  if (!target) return res.status(404).json({ message: 'User not found' });
  const { displayName, email, role, password } = req.body;

  if (displayName !== undefined) {
    if (!String(displayName).trim()) return res.status(400).json({ message: 'Display name cannot be empty' });
    target.displayName = String(displayName).trim();
  }
  if (email !== undefined && String(email).toLowerCase() !== target.email) {
    if (!EMAIL_RX.test(email)) return res.status(400).json({ message: 'Enter a valid email' });
    if (await User.exists({ email: email.toLowerCase(), _id: { $ne: target._id } })) {
      return res.status(409).json({ message: 'Another account already uses that email' });
    }
    target.email = email.toLowerCase();
  }
  if (role !== undefined && role !== target.role) {
    if (!['reader', 'admin'].includes(role)) return res.status(400).json({ message: 'Unknown role' });
    if (target.role === 'admin') {
      if (String(target._id) === req.user.id) return res.status(400).json({ message: 'You cannot remove your own admin role' });
      if (!(await otherAdminExists(target._id))) return res.status(400).json({ message: 'At least one admin must remain' });
    }
    target.role = role;
  }
  if (password) {
    if (password.length < 8) return res.status(400).json({ message: 'Password must be at least 8 characters' });
    target.passwordHash = await bcrypt.hash(password, 10);
  }
  await target.save();
  res.json({ _id: target._id, email: target.email, displayName: target.displayName, role: target.role });
});

// POST /api/admin/users/:id/coins   { delta, note }   (negative delta removes coins)
router.post('/:id/coins', checkId, async (req, res) => {
  const delta = Math.trunc(Number(req.body.delta));
  if (!Number.isFinite(delta) || delta === 0) return res.status(400).json({ message: 'Enter a non-zero number of coins' });
  const note = String(req.body.note || '').slice(0, 120) || (delta > 0 ? 'Granted by admin' : 'Removed by admin');
  const balance = await adjustCoins({ userId: req.params.id, delta, note });
  if (balance === null) return res.status(400).json({ message: 'User not found, or they do not have that many coins' });
  res.json({ balance });
});

// DELETE /api/admin/users/:id
router.delete('/:id', checkId, async (req, res) => {
  if (req.params.id === req.user.id) return res.status(400).json({ message: 'You cannot delete your own account here' });
  const target = await User.findById(req.params.id).select('role');
  if (!target) return res.status(404).json({ message: 'User not found' });
  if (target.role === 'admin' && !(await otherAdminExists(target._id))) {
    return res.status(400).json({ message: 'At least one admin must remain' });
  }
  await deleteUserData(target._id);
  res.json({ message: 'User deleted' });
});

module.exports = router;