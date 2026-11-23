const mongoose = require('mongoose');
const User = require('../models/User');
const CoinTransaction = require('../models/CoinTransaction');

// Runs fn inside a MongoDB transaction (Atlas supports these).
async function withSession(fn) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    session.endSession();
  }
}

// The balance change and its log entry succeed or fail together. A duplicate
// AdMob transaction id throws (code 11000) and rolls the balance change back.
async function creditCoins({ userId, amount, type, reference, note }) {
  return withSession(async (session) => {
    const user = await User.findByIdAndUpdate(
      userId,
      { $inc: { coins: amount, lifetimeCoins: amount } },
      { new: true, session }
    );
    if (!user) return null;
    await CoinTransaction.create(
      [{ user: userId, type, amount, balanceAfter: user.coins, reference, note }],
      { session }
    );
    return user.coins;
  });
}

// Admin adjustments. A negative delta only succeeds if the user has enough coins.
async function adjustCoins({ userId, delta, note }) {
  return withSession(async (session) => {
    const filter = delta < 0 ? { _id: userId, coins: { $gte: -delta } } : { _id: userId };
    const inc = delta > 0 ? { coins: delta, lifetimeCoins: delta } : { coins: delta };
    const user = await User.findOneAndUpdate(filter, { $inc: inc }, { new: true, session });
    if (!user) return null;
    await CoinTransaction.create(
      [{ user: userId, type: 'admin_adjustment', amount: delta, balanceAfter: user.coins, note }],
      { session }
    );
    return user.coins;
  });
}

module.exports = { withSession, creditCoins, adjustCoins };