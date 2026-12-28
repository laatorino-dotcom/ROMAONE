import { Router } from 'express';
import { db, now, getSetting, setSetting } from '../db';
import { requireAuth, requireAdmin, audit, createSession } from '../auth';
import { HttpError, parseId, asyncHandler, cleanText } from '../util';
import { recomputeAllAwards, notify } from '../economy';
import { onlineUserIds, pushUser } from '../realtime';

const router = Router();
router.use(requireAuth, requireAdmin);

const num = (v: any, min: number, max: number, label: string): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `${label} must be between ${min} and ${max}`);
  return Math.round(n);
};

/* ------------------------------ dashboard ------------------------------ */

router.get('/dashboard', asyncHandler(async (_req, res) => {
  const dayStart = now() - 24 * 3600 * 1000;
  const c = (sql: string, ...args: any[]) => (db.prepare(sql).get(...args) as any).c as number;
  res.json({
    total_users: c('SELECT COUNT(*) c FROM users'),
    active_users_24h: c('SELECT COUNT(DISTINCT user_id) c FROM login_history WHERE created_at >= ?', dayStart),
    online_users: onlineUserIds().length,
    new_users_24h: c('SELECT COUNT(*) c FROM users WHERE created_at >= ?', dayStart),
    suspended_users: c("SELECT COUNT(*) c FROM users WHERE status != 'active'"),
    total_posts: c('SELECT COUNT(*) c FROM posts'),
    total_videos: c('SELECT COUNT(*) c FROM videos'),
    total_messages: c('SELECT COUNT(*) c FROM messages'),
    total_gifts: c('SELECT COUNT(*) c FROM gift_transactions'),
    gift_coins_24h: c('SELECT COALESCE(SUM(coin_cost),0) c FROM gift_transactions WHERE created_at >= ?', dayStart),
    active_live: c("SELECT COUNT(*) c FROM live_streams WHERE status = 'live'"),
    live_today: c('SELECT COUNT(*) c FROM live_streams WHERE started_at >= ?', dayStart),
    active_battles: c("SELECT COUNT(*) c FROM battles WHERE status IN ('invited','live')"),
    open_reports: c("SELECT COUNT(*) c FROM reports WHERE status = 'open'"),
    active_calls: c("SELECT COUNT(*) c FROM calls WHERE status IN ('ringing','accepted')"),
    coins_in_circulation: c('SELECT COALESCE(SUM(coin_balance),0) c FROM users'),
    creator_balance_total: c('SELECT COALESCE(SUM(total_balance),0) c FROM creator_balances'),
  });
}));

/* ---------------------------- user management ---------------------------- */

router.get('/users', asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const status = String(req.query.status || '').trim();
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const where: string[] = [];
  const args: any[] = [];
  if (q) {
    where.push('(username LIKE ? OR email LIKE ? OR first_name LIKE ? OR last_name LIKE ?)');
    args.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (status && status !== 'all') {
    where.push('status = ?');
    args.push(status);
  }
  const rows = db
    .prepare(
      `SELECT id, first_name, last_name, username, email, avatar, role, status, is_verified, email_verified,
        coin_balance, suspended_until, created_at, last_login_at,
        (SELECT COUNT(*) FROM posts p WHERE p.user_id = users.id) AS posts,
        (SELECT COALESCE(points,0) FROM creator_points cp WHERE cp.user_id = users.id) AS creator_points
       FROM users ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`,
    )
    .all(...args, limit) as any[];
  res.json({ users: rows });
}));

router.get('/users/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any;
  if (!user) throw new HttpError(404, 'User not found');
  const { password_hash, reset_code, reset_expires, verify_code, verify_expires, ...safe } = user;
  res.json({
    user: { ...safe, is_verified: !!safe.is_verified, email_verified: !!safe.email_verified },
    creator: {
      points: (db.prepare('SELECT points FROM creator_points WHERE user_id = ?').get(id) as any)?.points || 0,
      balance: db.prepare('SELECT * FROM creator_balances WHERE user_id = ?').get(id) || null,
    },
    gifter: { coins_spent: (db.prepare('SELECT coins_spent FROM gifter_points WHERE user_id = ?').get(id) as any)?.coins_spent || 0 },
    badges: db.prepare('SELECT badge_code, awarded_at FROM user_badges WHERE user_id = ?').all(id),
    reports_against: (db.prepare("SELECT COUNT(*) c FROM reports WHERE target_type = 'user' AND target_id = ?").get(id) as any).c,
    active_sessions: (db.prepare('SELECT COUNT(*) c FROM sessions WHERE user_id = ? AND expires_at > ?').get(id, now()) as any).c,
  });
}));

router.post('/users/:id/verify', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const u = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!u) throw new HttpError(404, 'User not found');
  const verified = req.body?.verified !== false;
  db.prepare('UPDATE users SET is_verified = ? WHERE id = ?').run(verified ? 1 : 0, id);
  audit(req.user!.id, verified ? 'verify_user' : 'unverify_user', 'user', id);
  if (verified) notify(id, 'verified', req.user!.id, null, 'verified your ROMAONE account');
  pushUser(id, { type: 'user:updated', user_id: id });
  res.json({ ok: true, is_verified: verified });
}));

router.post('/users/:id/ban', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === req.user!.id) throw new HttpError(400, 'You cannot moderate your own account');
  const u = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id) as any;
  if (!u) throw new HttpError(404, 'User not found');
  if (u.role === 'admin') throw new HttpError(403, 'Administrators cannot be banned');
  const days = Math.min(3650, Math.max(0, Number(req.body?.days) || 0));
  const reason = cleanText(req.body?.reason || '', 300);
  db.prepare("UPDATE users SET status = 'banned', suspended_until = NULL WHERE id = ?").run(id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req.user!.id, 'ban_user', 'user', id, { reason });
  notify(id, 'moderation', null, null, `Your account was banned. ${reason}`.trim(), true);
  res.json({ ok: true, status: 'banned', days });
}));

router.post('/users/:id/suspend', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === req.user!.id) throw new HttpError(400, 'You cannot moderate your own account');
  const u = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id) as any;
  if (!u) throw new HttpError(404, 'User not found');
  if (u.role === 'admin') throw new HttpError(403, 'Administrators cannot be suspended');
  const days = num(req.body?.days ?? 7, 1, 3650, 'Days');
  const reason = cleanText(req.body?.reason || '', 300);
  const until = now() + days * 24 * 3600 * 1000;
  db.prepare("UPDATE users SET status = 'suspended', suspended_until = ? WHERE id = ?").run(until, id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req.user!.id, 'suspend_user', 'user', id, { days, reason });
  notify(id, 'moderation', null, null, `Your account was suspended for ${days} day(s). ${reason}`.trim(), true);
  res.json({ ok: true, status: 'suspended', suspended_until: until });
}));

router.post('/users/:id/unban', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const u = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!u) throw new HttpError(404, 'User not found');
  db.prepare("UPDATE users SET status = 'active', suspended_until = NULL WHERE id = ?").run(id);
  audit(req.user!.id, 'unban_user', 'user', id);
  notify(id, 'moderation', null, null, 'Your account access was restored', true);
  res.json({ ok: true, status: 'active' });
}));

router.post('/users/:id/role', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  if (id === req.user!.id) throw new HttpError(400, 'You cannot change your own role');
  const role = req.body?.role === 'admin' ? 'admin' : 'user';
  const u = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!u) throw new HttpError(404, 'User not found');
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
  audit(req.user!.id, 'set_role', 'user', id, { role });
  res.json({ ok: true, role });
}));

/* ----------------------------- moderation ------------------------------ */

const CONTENT_TABLES: Record<string, { table: string; select: string; owner: string }> = {
  posts: { table: 'posts', select: 'id, user_id, text AS content, created_at', owner: 'user_id' },
  videos: { table: 'videos', select: 'id, user_id, description AS content, created_at', owner: 'user_id' },
  comments: { table: 'comments', select: 'id, user_id, text AS content, created_at', owner: 'user_id' },
  video_comments: { table: 'video_comments', select: 'id, user_id, text AS content, created_at', owner: 'user_id' },
  live_comments: { table: 'live_comments', select: 'id, user_id, content, created_at', owner: 'user_id' },
};

router.get('/content', asyncHandler(async (req, res) => {
  const type = String(req.query.type || 'posts');
  const conf = CONTENT_TABLES[type];
  if (!conf) throw new HttpError(400, 'Unknown content type');
  const q = String(req.query.q || '').trim().slice(0, 80);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const likeCol = type === 'videos' ? 'description' : type === 'live_comments' ? 'content' : 'text';
  const rows = q
    ? db
        .prepare(
          `SELECT ${conf.select}, (SELECT username FROM users u WHERE u.id = ${conf.table}.user_id) AS username
           FROM ${conf.table} WHERE ${likeCol} LIKE ? ORDER BY id DESC LIMIT ?`,
        )
        .all(`%${q}%`, limit)
    : db
        .prepare(
          `SELECT ${conf.select}, (SELECT username FROM users u WHERE u.id = ${conf.table}.user_id) AS username
           FROM ${conf.table} ORDER BY id DESC LIMIT ?`,
        )
        .all(limit);
  res.json({ items: rows });
}));

router.delete('/content/:type/:id', asyncHandler(async (req, res) => {
  const type = String(req.params.type);
  const id = parseId(req.params.id);
  const conf = CONTENT_TABLES[type];
  if (!conf) throw new HttpError(400, 'Unknown content type');
  const row = db.prepare(`SELECT * FROM ${conf.table} WHERE id = ?`).get(id) as any;
  if (!row) throw new HttpError(404, 'Content not found');
  if (type === 'posts') {
    db.prepare('DELETE FROM post_reactions WHERE post_id = ?').run(id);
    db.prepare('DELETE FROM comments WHERE post_id = ?').run(id);
    db.prepare('DELETE FROM post_hashtags WHERE post_id = ?').run(id);
    db.prepare('DELETE FROM saved_posts WHERE post_id = ?').run(id);
    db.prepare('DELETE FROM posts WHERE id = ?').run(id);
  } else if (type === 'videos') {
    db.prepare('DELETE FROM video_likes WHERE video_id = ?').run(id);
    db.prepare('DELETE FROM video_favorites WHERE video_id = ?').run(id);
    db.prepare('DELETE FROM video_comments WHERE video_id = ?').run(id);
    db.prepare('DELETE FROM videos WHERE id = ?').run(id);
  } else if (type === 'live_comments') {
    db.prepare('UPDATE live_comments SET deleted = 1 WHERE id = ?').run(id);
  } else {
    db.prepare(`DELETE FROM ${conf.table} WHERE id = ?`).run(id);
  }
  audit(req.user!.id, 'remove_content', type, id, { owner: row[conf.owner] });
  const owner = Number(row[conf.owner]);
  if (owner) notify(owner, 'moderation', null, null, `Your ${type.replace('_', ' ')} content was removed by moderation`, true);
  res.json({ ok: true });
}));

/* ------------------------------- reports ------------------------------- */

router.get('/reports', asyncHandler(async (req, res) => {
  const status = String(req.query.status || 'open');
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
  const rows =
    status === 'all'
      ? db.prepare('SELECT * FROM reports ORDER BY id DESC LIMIT ?').all(limit)
      : db.prepare('SELECT * FROM reports WHERE status = ? ORDER BY id DESC LIMIT ?').all(status, limit);
  const enriched = (rows as any[]).map((r) => {
    const reporter = db.prepare('SELECT id, username, first_name, last_name FROM users WHERE id = ?').get(r.reporter_id) || null;
    const targetUser =
      r.target_type === 'user' ? db.prepare('SELECT id, username, avatar FROM users WHERE id = ?').get(r.target_id) || null : null;
    return { ...r, reporter, target_user: targetUser };
  });
  res.json({ reports: enriched, counts: db.prepare('SELECT status, COUNT(*) c FROM reports GROUP BY status').all() });
}));

router.post('/reports/:id/resolve', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const r = db.prepare('SELECT * FROM reports WHERE id = ?').get(id) as any;
  if (!r) throw new HttpError(404, 'Report not found');
  if (r.status !== 'open') throw new HttpError(400, 'Report already handled');
  const resolution = req.body?.action === 'reject' ? 'rejected' : 'resolved';
  const note = cleanText(req.body?.note || '', 500);
  db.prepare('UPDATE reports SET status = ?, resolved_by = ?, resolution_note = ? WHERE id = ?').run(resolution, req.user!.id, note, id);
  audit(req.user!.id, resolution === 'rejected' ? 'reject_report' : 'resolve_report', 'report', id, {
    target_type: r.target_type,
    target_id: r.target_id,
    note,
  });
  if (resolution === 'resolved') {
    notify(r.reporter_id, 'report', req.user!.id, id, 'reviewed your report. Thank you for keeping ROMAONE safe.');
    db.prepare("INSERT INTO notifications (user_id, type, actor_id, ref_id, text, created_at) VALUES (?,?,?,?,?,?)").run(
      r.reporter_id,
      'report_resolved',
      null,
      id,
      note ? `Report resolved: ${note}` : 'Your report was resolved.',
      now(),
    );
  }
  res.json({ ok: true, status: resolution });
}));

/* -------------------------- coins & gifts config -------------------------- */

router.get('/gifts', asyncHandler(async (_req, res) => {
  const gifts = db.prepare('SELECT * FROM gifts ORDER BY sort ASC, coin_price ASC').all();
  const totals = db
    .prepare(
      `SELECT g.id AS gift_id, COUNT(t.id) AS sent, COALESCE(SUM(t.quantity),0) AS quantity, COALESCE(SUM(t.coin_cost),0) AS coins
       FROM gifts g LEFT JOIN gift_transactions t ON t.gift_id = g.id GROUP BY g.id`,
    )
    .all();
  res.json({ gifts, stats: totals });
}));

router.put('/gifts/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const g = db.prepare('SELECT * FROM gifts WHERE id = ?').get(id) as any;
  if (!g) throw new HttpError(404, 'Gift not found');
  const price = req.body?.coin_price !== undefined ? num(req.body.coin_price, 1, 1_000_000, 'Coin price') : g.coin_price;
  const name = req.body?.name ? cleanText(req.body.name, 40) : g.name;
  const description = req.body?.description !== undefined ? cleanText(req.body.description, 200) : g.description;
  const animation = req.body?.animation ? cleanText(req.body.animation, 40) : g.animation;
  const sort = req.body?.sort !== undefined ? num(req.body.sort, 0, 9999, 'Sort') : g.sort;
  db.prepare('UPDATE gifts SET name = ?, coin_price = ?, description = ?, animation = ?, sort = ? WHERE id = ?').run(
    name,
    price,
    description,
    animation,
    sort,
    id,
  );
  audit(req.user!.id, 'update_gift', 'gift', id, { name, coin_price: price });
  res.json({ gift: db.prepare('SELECT * FROM gifts WHERE id = ?').get(id) });
}));

router.get('/transactions', asyncHandler(async (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
  const gifts = db
    .prepare(
      `SELECT t.*, g.name AS gift_name, g.icon AS gift_icon,
        su.username AS sender_username, ru.username AS receiver_username
       FROM gift_transactions t
       LEFT JOIN gifts g ON g.id = t.gift_id
       LEFT JOIN users su ON su.id = t.sender_id
       LEFT JOIN users ru ON ru.id = t.receiver_id
       ORDER BY t.id DESC LIMIT ?`,
    )
    .all(limit);
  const coins = db
    .prepare(
      `SELECT ct.*, u.username FROM coin_transactions ct LEFT JOIN users u ON u.id = ct.user_id
       ORDER BY ct.id DESC LIMIT ?`,
    )
    .all(limit);
  res.json({ gifts, coins });
}));

/* ------------------------------ level config ----------------------------- */

router.get('/levels', asyncHandler(async (_req, res) => {
  res.json({
    creator_levels: db.prepare('SELECT * FROM creator_levels ORDER BY level ASC').all(),
    gifter_levels: db.prepare('SELECT * FROM gifter_levels ORDER BY level ASC').all(),
    badges: db.prepare('SELECT * FROM badges ORDER BY kind, level').all(),
    play_buttons: db.prepare('SELECT * FROM play_buttons ORDER BY level_required ASC').all(),
    settings: {
      daily_bonus: getSetting('daily_bonus', { amount: 100 }),
      registration_bonus: getSetting('registration_bonus', { amount: 500 }),
      task_rewards: getSetting('task_rewards', {}),
      battle_duration: getSetting('battle_duration', { seconds: 300 }),
    },
  });
}));

router.put('/levels/creator/:level', asyncHandler(async (req, res) => {
  const level = num(req.params.level, 1, 100, 'Level');
  const row = db.prepare('SELECT * FROM creator_levels WHERE level = ?').get(level) as any;
  if (!row) throw new HttpError(404, 'Creator level not found');
  const required = req.body?.points_required !== undefined ? num(req.body.points_required, 1, 100_000_000, 'Points required') : row.points_required;
  const rankName = req.body?.rank_name ? cleanText(req.body.rank_name, 60) : row.rank_name;
  const color = req.body?.color ? cleanText(req.body.color, 20) : row.color;
  const frame = req.body?.frame ? cleanText(req.body.frame, 30) : row.frame;
  db.prepare('UPDATE creator_levels SET points_required = ?, rank_name = ?, color = ?, frame = ? WHERE level = ?').run(
    required,
    rankName,
    color,
    frame,
    level,
  );
  audit(req.user!.id, 'update_creator_level', 'creator_level', level, { points_required: required, rank_name: rankName });
  recomputeAllAwards();
  res.json({ level: db.prepare('SELECT * FROM creator_levels WHERE level = ?').get(level) });
}));

router.put('/levels/gifter/:level', asyncHandler(async (req, res) => {
  const level = num(req.params.level, 1, 100, 'Level');
  const row = db.prepare('SELECT * FROM gifter_levels WHERE level = ?').get(level) as any;
  if (!row) throw new HttpError(404, 'Gifter level not found');
  const required = req.body?.coins_required !== undefined ? num(req.body.coins_required, 1, 10_000_000_000, 'Coins required') : row.coins_required;
  const rankName = req.body?.rank_name ? cleanText(req.body.rank_name, 60) : row.rank_name;
  const color = req.body?.color ? cleanText(req.body.color, 20) : row.color;
  db.prepare('UPDATE gifter_levels SET coins_required = ?, rank_name = ?, color = ? WHERE level = ?').run(required, rankName, color, level);
  audit(req.user!.id, 'update_gifter_level', 'gifter_level', level, { coins_required: required, rank_name: rankName });
  recomputeAllAwards();
  res.json({ level: db.prepare('SELECT * FROM gifter_levels WHERE level = ?').get(level) });
}));

router.put('/badges/:code', asyncHandler(async (req, res) => {
  const code = cleanText(req.params.code, 40);
  const row = db.prepare('SELECT * FROM badges WHERE code = ?').get(code) as any;
  if (!row) throw new HttpError(404, 'Badge not found');
  const name = req.body?.name ? cleanText(req.body.name, 60) : row.name;
  const color = req.body?.color ? cleanText(req.body.color, 20) : row.color;
  const icon = req.body?.icon ? cleanText(req.body.icon, 8) : row.icon;
  const level = req.body?.level !== undefined ? num(req.body.level, 0, 100, 'Level') : row.level;
  const description = req.body?.description !== undefined ? cleanText(req.body.description, 200) : row.description;
  db.prepare('UPDATE badges SET name = ?, color = ?, icon = ?, level = ?, description = ? WHERE code = ?').run(name, color, icon, level, description, code);
  audit(req.user!.id, 'update_badge', 'badge', undefined, { code, name, level });
  res.json({ badge: db.prepare('SELECT * FROM badges WHERE code = ?').get(code) });
}));

router.put('/play-buttons/:code', asyncHandler(async (req, res) => {
  const code = cleanText(req.params.code, 40);
  const row = db.prepare('SELECT * FROM play_buttons WHERE code = ?').get(code) as any;
  if (!row) throw new HttpError(404, 'Play button not found');
  const name = req.body?.name ? cleanText(req.body.name, 60) : row.name;
  const color = req.body?.color ? cleanText(req.body.color, 20) : row.color;
  const level = req.body?.level_required !== undefined ? num(req.body.level_required, 1, 100, 'Level required') : row.level_required;
  const description = req.body?.description !== undefined ? cleanText(req.body.description, 200) : row.description;
  db.prepare('UPDATE play_buttons SET name = ?, color = ?, level_required = ?, description = ? WHERE code = ?').run(name, color, level, description, code);
  audit(req.user!.id, 'update_play_button', 'play_button', undefined, { code, level_required: level });
  res.json({ play_button: db.prepare('SELECT * FROM play_buttons WHERE code = ?').get(code) });
}));

/* ------------------------------- settings ------------------------------- */

const TASK_KEYS = ['daily_login', 'create_post', 'create_story', 'send_message', 'send_gift', 'watch_live', 'follow_user', 'upload_video'];

router.put('/settings', asyncHandler(async (req, res) => {
  const body = req.body || {};
  const changed: Record<string, any> = {};
  if (body.daily_bonus !== undefined) {
    const amount = num(body.daily_bonus?.amount ?? body.daily_bonus, 1, 100_000, 'Daily bonus');
    setSetting('daily_bonus', { amount });
    changed.daily_bonus = { amount };
  }
  if (body.registration_bonus !== undefined) {
    const amount = num(body.registration_bonus?.amount ?? body.registration_bonus, 0, 100_000, 'Registration bonus');
    setSetting('registration_bonus', { amount });
    changed.registration_bonus = { amount };
  }
  if (body.battle_duration !== undefined) {
    const seconds = num(body.battle_duration?.seconds ?? body.battle_duration, 60, 1800, 'Battle duration');
    setSetting('battle_duration', { seconds });
    changed.battle_duration = { seconds };
  }
  if (body.task_rewards !== undefined) {
    const current = getSetting<Record<string, number>>('task_rewards', {});
    const next: Record<string, number> = { ...current };
    for (const [key, value] of Object.entries(body.task_rewards || {})) {
      if (!TASK_KEYS.includes(key)) throw new HttpError(400, `Unknown task: ${key}`);
      next[key] = num(value, 0, 100_000, `Task reward ${key}`);
    }
    setSetting('task_rewards', next);
    changed.task_rewards = next;
  }
  if (!Object.keys(changed).length) throw new HttpError(400, 'Nothing to update');
  audit(req.user!.id, 'update_settings', 'settings', undefined, changed);
  res.json({ ok: true, changed });
}));

router.post('/economy/recompute', asyncHandler(async (req, res) => {
  const result = recomputeAllAwards();
  audit(req.user!.id, 'recompute_awards', 'system', undefined, { users: result });
  res.json({ ok: true, users: result });
}));

/* ------------------------------ audit logs ------------------------------ */

router.get('/audit', asyncHandler(async (req, res) => {
  const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 100));
  const rows = db
    .prepare(
      `SELECT l.*, u.username AS admin_username FROM admin_audit_logs l
       LEFT JOIN users u ON u.id = l.admin_id ORDER BY l.id DESC LIMIT ?`,
    )
    .all(limit);
  res.json({ logs: rows });
}));

export default router;

// Unused import guard for session helpers (kept for future admin impersonation tooling).
void createSession;
