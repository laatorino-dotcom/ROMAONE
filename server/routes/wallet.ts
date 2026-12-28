import { Router } from 'express';
import { db, now, getSetting } from '../db';
import { publicUser, requireAuth, creatorLevelFor, gifterLevelFor } from '../auth';
import { HttpError, parseId, jsonParse, rateLimit } from '../util';
import { sendGift, getAwards, dayKey, awardTask, notify } from '../economy';

const router = Router();

const TASK_META: Record<string, { label: string; check: (userId: number, dayStart: number) => boolean }> = {
  daily_post: {
    label: 'Publish a post today',
    check: (u, t) => !!(db.prepare('SELECT 1 FROM posts WHERE user_id = ? AND created_at >= ? LIMIT 1').get(u, t)),
  },
  first_gift: {
    label: 'Send a gift today',
    check: (u, t) => !!(db.prepare('SELECT 1 FROM gift_transactions WHERE sender_id = ? AND created_at >= ? LIMIT 1').get(u, t)),
  },
  follow_user: {
    label: 'Follow someone today',
    check: (u, t) => !!(db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND created_at >= ? LIMIT 1').get(u, t)),
  },
};

function startOfToday() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

function nextLevelInfo(kind: 'creator' | 'gifter', current: number) {
  const row =
    kind === 'creator'
      ? (db.prepare('SELECT level, points_required AS required, rank_name FROM creator_levels WHERE points_required > ? ORDER BY points_required ASC LIMIT 1').get(current) as any)
      : (db.prepare('SELECT level, coins_required AS required, rank_name FROM gifter_levels WHERE coins_required > ? ORDER BY coins_required ASC LIMIT 1').get(current) as any);
  return row ? { level: row.level, required: row.required, rank_name: row.rank_name } : null;
}

function balanceSummary(userId: number) {
  const bal = (db.prepare('SELECT * FROM creator_balances WHERE user_id = ?').get(userId) as any) || { total_balance: 0, available_balance: 0 };
  const cp = (db.prepare('SELECT points FROM creator_points WHERE user_id = ?').get(userId) as any)?.points || 0;
  const gp = (db.prepare('SELECT coins_spent FROM gifter_points WHERE user_id = ?').get(userId) as any)?.coins_spent || 0;
  const cLvl = creatorLevelFor(cp);
  const gLvl = gifterLevelFor(gp);
  const ts = now();
  const sum = (col: string, from: number) =>
    (db.prepare(`SELECT COALESCE(SUM(coin_cost),0) s, COUNT(*) c FROM gift_transactions WHERE ${col} = ? AND created_at >= ?`).get(userId, from) as any);
  return {
    coin_balance: (db.prepare('SELECT coin_balance FROM users WHERE id = ?').get(userId) as any)?.coin_balance || 0,
    creator_balance: { total: bal.total_balance || 0, available: bal.available_balance || 0 },
    creator_points: cp,
    creator_level: cLvl.level,
    creator_rank: cLvl.rank_name,
    creator_color: cLvl.color,
    creator_next: nextLevelInfo('creator', cp),
    gifter_points: gp,
    gifter_level: gLvl.level,
    gifter_rank: gLvl.rank_name,
    gifter_color: gLvl.color,
    gifter_next: nextLevelInfo('gifter', gp),
    received: {
      today: sum('receiver_id', startOfToday()),
      week: sum('receiver_id', ts - 7 * 864e5),
      month: sum('receiver_id', ts - 30 * 864e5),
      all: sum('receiver_id', 0),
    },
    sent: {
      today: sum('sender_id', startOfToday()),
      week: sum('sender_id', ts - 7 * 864e5),
      month: sum('sender_id', ts - 30 * 864e5),
      all: sum('sender_id', 0),
    },
  };
}

router.get('/gifts', (_req, res) => {
  res.json(db.prepare('SELECT id, name, icon, coin_price, animation, description FROM gifts ORDER BY sort, coin_price').all());
});

router.get('/levels', (_req, res) => {
  res.json(getAwards());
});

router.get('/economy/overview', requireAuth, (req, res) => {
  const me = req.user!.id;
  const summary = balanceSummary(me);
  const rewards = getSetting<Record<string, number>>('task_rewards', {});
  const today = dayKey();
  const ts = startOfToday();
  const done = new Map(
    (db.prepare('SELECT task_key, reward FROM task_completions WHERE user_id = ? AND day = ?').all(me, today) as any[]).map((r) => [r.task_key, r.reward]),
  );
  const tasks = Object.entries(rewards).map(([key, reward]) => ({
    key,
    label: TASK_META[key]?.label || key.replace(/_/g, ' '),
    reward: Number(reward),
    completed: done.has(key),
    eligible: TASK_META[key] ? TASK_META[key].check(me, ts) : false,
    checkable: !!TASK_META[key],
  }));
  const bonus = getSetting<{ amount: number }>('daily_bonus', { amount: 100 });
  const claimedBonus = !!db.prepare("SELECT 1 FROM coin_transactions WHERE user_id = ? AND type = 'daily_bonus' AND created_at >= ?").get(me, ts);
  const badges = db
    .prepare(
      `SELECT b.code, b.name, b.kind, b.level, b.icon, b.color, b.description, ub.awarded_at
       FROM badges b LEFT JOIN user_badges ub ON ub.badge_code = b.code AND ub.user_id = ? ORDER BY b.kind, b.level`,
    )
    .all(me);
  const playButtons = db
    .prepare(
      `SELECT pb.code, pb.name, pb.color, pb.level_required, pb.description, upb.awarded_at
       FROM play_buttons pb LEFT JOIN user_play_buttons upb ON upb.button_code = pb.code AND upb.user_id = ? ORDER BY pb.level_required`,
    )
    .all(me);
  res.json({ ...summary, tasks, daily_bonus: { amount: bonus.amount || 0, claimed: claimedBonus, day: today }, badges, play_buttons: playButtons });
});

router.post('/wallet/daily-bonus', requireAuth, (req, res) => {
  const me = req.user!.id;
  const ts = startOfToday();
  const claimed = db.prepare("SELECT 1 FROM coin_transactions WHERE user_id = ? AND type = 'daily_bonus' AND created_at >= ?").get(me, ts);
  if (claimed) throw new HttpError(400, 'Daily bonus already claimed today');
  const bonus = getSetting<{ amount: number }>('daily_bonus', { amount: 100 });
  const amount = Math.max(0, Math.min(100000, Number(bonus.amount) || 100));
  if (amount <= 0) throw new HttpError(400, 'Daily bonus is disabled');
  const balance = db.transaction(() => {
    const u = db.prepare('UPDATE users SET coin_balance = coin_balance + ? WHERE id = ?').run(amount, me);
    if (!u.changes) throw new HttpError(404, 'User not found');
    db.prepare('INSERT INTO coin_transactions (user_id, amount, type, meta, created_at) VALUES (?,?,?,?,?)').run(me, amount, 'daily_bonus', '{}', now());
    notify(me, 'reward', null, null, `Daily bonus claimed: +${amount} coins`, true);
    return (db.prepare('SELECT coin_balance FROM users WHERE id = ?').get(me) as any).coin_balance;
  })();
  res.json({ ok: true, amount, coin_balance: balance });
});

router.post('/tasks/:key/claim', requireAuth, (req, res) => {
  const me = req.user!.id;
  const key = String(req.params.key).slice(0, 40);
  const rewards = getSetting<Record<string, number>>('task_rewards', {});
  if (!(key in rewards)) throw new HttpError(404, 'Unknown task');
  const meta = TASK_META[key];
  const ts = startOfToday();
  if (meta && !meta.check(me, ts)) throw new HttpError(400, 'Task not completed yet today');
  const reward = awardTask(me, key);
  if (reward <= 0) throw new HttpError(400, 'Task reward already claimed today');
  res.json({ ok: true, reward, coin_balance: (db.prepare('SELECT coin_balance FROM users WHERE id = ?').get(me) as any).coin_balance });
});

router.post('/gifts/send', requireAuth, rateLimit('gift-send', 120, 60000), (req, res) => {
  const me = req.user!.id;
  const b = req.body || {};
  const giftId = parseId(b.gift_id);
  const receiverId = parseId(b.receiver_id);
  const quantity = Math.max(1, Math.min(100, parseInt(String(b.quantity || '1'), 10) || 1));
  const context = ['profile', 'live', 'battle'].includes(b.context) ? b.context : 'profile';
  const idempotencyKey = String(b.idempotency_key || '').slice(0, 100);
  if (!idempotencyKey) throw new HttpError(400, 'Missing idempotency key');
  const streamId = b.stream_id ? parseId(b.stream_id) : null;
  const battleId = b.battle_id ? parseId(b.battle_id) : null;
  const result = sendGift({
    senderId: me,
    receiverId,
    giftId,
    quantity,
    context,
    streamId,
    battleId,
    idempotencyKey,
  });
  res.json(result);
});

router.get('/wallet/transactions', requireAuth, (req, res) => {
  const me = req.user!.id;
  const limit = Math.min(100, parseInt(String(req.query.limit || '50'), 10) || 50);
  const rows = db.prepare('SELECT * FROM coin_transactions WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(me, limit) as any[];
  res.json(rows.map((r) => ({ ...r, meta: jsonParse(r.meta, {}) })));
});

router.get('/creator/balance', requireAuth, (req, res) => {
  const me = req.user!.id;
  const summary = balanceSummary(me);
  const history = db
    .prepare(
      `SELECT gt.*, g.name AS gift_name, g.icon AS gift_icon, g.coin_price,
              s.username AS sender_username, s.avatar AS sender_avatar, s.first_name AS sender_first_name, s.last_name AS sender_last_name
       FROM gift_transactions gt JOIN gifts g ON g.id = gt.gift_id JOIN users s ON s.id = gt.sender_id
       WHERE gt.receiver_id = ? ORDER BY gt.id DESC LIMIT 50`,
    )
    .all(me);
  res.json({ ...summary, history });
});

router.get('/gifts/history', requireAuth, (req, res) => {
  const me = req.user!.id;
  const direction = String(req.query.direction || 'received');
  const col = direction === 'sent' ? 'gt.sender_id' : 'gt.receiver_id';
  const rows = db
    .prepare(
      `SELECT gt.*, g.name AS gift_name, g.icon AS gift_icon, g.coin_price,
              su.username AS sender_username, su.avatar AS sender_avatar,
              ru.username AS receiver_username, ru.avatar AS receiver_avatar
       FROM gift_transactions gt JOIN gifts g ON g.id = gt.gift_id
       JOIN users su ON su.id = gt.sender_id JOIN users ru ON ru.id = gt.receiver_id
       WHERE ${col} = ? ORDER BY gt.id DESC LIMIT 100`,
    )
    .all(me);
  res.json(rows);
});

const RANK_CATEGORIES: Record<string, (start: number) => any[]> = {
  streamers: (start) =>
    db
      .prepare('SELECT host_id AS uid, SUM(points) AS value FROM live_streams WHERE started_at >= ? GROUP BY host_id ORDER BY value DESC LIMIT 50')
      .all(start),
  live_viewers: (start) =>
    db
      .prepare('SELECT user_id AS uid, COUNT(DISTINCT stream_id) AS value FROM live_viewers WHERE joined_at >= ? GROUP BY user_id ORDER BY value DESC LIMIT 50')
      .all(start),
  gift_senders: (start) =>
    db
      .prepare('SELECT sender_id AS uid, SUM(coin_cost) AS value FROM gift_transactions WHERE created_at >= ? GROUP BY sender_id ORDER BY value DESC LIMIT 50')
      .all(start),
  gift_receivers: (start) =>
    db
      .prepare('SELECT receiver_id AS uid, SUM(coin_cost) AS value FROM gift_transactions WHERE created_at >= ? GROUP BY receiver_id ORDER BY value DESC LIMIT 50')
      .all(start),
  battle_winners: (start) =>
    db
      .prepare(
        `SELECT uid, COUNT(*) AS value FROM (
           SELECT CASE WHEN winner_side = 'host' THEN host_id ELSE opponent_id END AS uid
           FROM battles WHERE status = 'ended' AND winner_side IN ('host','opponent') AND ended_at >= ?
         ) GROUP BY uid ORDER BY value DESC LIMIT 50`,
      )
      .all(start),
  video_creators: (start) =>
    db
      .prepare('SELECT user_id AS uid, SUM(views) AS value FROM videos WHERE created_at >= ? GROUP BY user_id ORDER BY value DESC LIMIT 50')
      .all(start),
  popular: (start) =>
    db
      .prepare(
        `SELECT uid, SUM(w) AS value FROM (
           SELECT following_id AS uid, 10 AS w FROM follows WHERE created_at >= ?
           UNION ALL
           SELECT p.user_id AS uid, 1 AS w FROM post_reactions r JOIN posts p ON p.id = r.post_id WHERE r.created_at >= ?
         ) GROUP BY uid ORDER BY value DESC LIMIT 50`,
      )
      .all(start, start),
};

router.get('/rankings', (req, res) => {
  const category = RANK_CATEGORIES[String(req.query.category || 'popular')] ? String(req.query.category || 'popular') : 'popular';
  const period = ['daily', 'weekly', 'monthly', 'all'].includes(String(req.query.period)) ? String(req.query.period) : 'all';
  const ts = now();
  const start = period === 'daily' ? ts - 864e5 : period === 'weekly' ? ts - 7 * 864e5 : period === 'monthly' ? ts - 30 * 864e5 : 0;
  const rows = RANK_CATEGORIES[category](start) as { uid: number; value: number }[];
  const users = rows
    .map((r, i) => {
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(r.uid) as any;
      if (!u || u.status === 'banned') return null;
      return { position: 0, user: publicUser(u, req.user?.id), value: Number(r.value) || 0 };
    })
    .filter(Boolean)
    .map((r: any, i: number) => ({ ...r, position: i + 1 }));
  res.json({ category, period, rows: users });
});

export default router;
