import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { db, now, UPLOAD_DIR } from '../db';
import { publicUser, requireAuth, isBlockedBetween } from '../auth';
import { HttpError, parseId, rateLimit, randomToken } from '../util';
import { notify } from '../economy';
import { onlineUserIds } from '../realtime';

const router = Router();

// ---------- Uploads ----------
const allowed = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'video/mp4', 'video/webm', 'video/quicktime',
  'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/ogg', 'audio/wav',
  'application/pdf',
]);
const extByMime: Record<string, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
  'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov',
  'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/wav': '.wav',
  'application/pdf': '.pdf',
};
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!allowed.has(file.mimetype)) return cb(new HttpError(400, 'Unsupported file type') as any);
    cb(null, true);
  },
});

router.post('/upload', requireAuth, rateLimit('upload', 60, 60000), upload.single('file'), (req, res) => {
  const file = req.file;
  if (!file) throw new HttpError(400, 'No file provided');
  const ext = extByMime[file.mimetype] || '.bin';
  const name = `${Date.now()}-${randomToken(8)}${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), file.buffer);
  res.json({ url: `/uploads/${name}`, type: file.mimetype, size: file.size });
});

// ---------- Profiles ----------
router.get('/users/:id', (req, res) => {
  const id = parseId(req.params.id);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any;
  if (!row) throw new HttpError(404, 'User not found');
  if (row.status === 'banned' || row.status === 'deactivated') throw new HttpError(404, 'User not found');
  const viewerId = req.user?.id;
  if (viewerId && isBlockedBetween(viewerId, id)) {
    return res.json({ user: { id, username: row.username, first_name: row.first_name, last_name: row.last_name, avatar: row.avatar, blocked: true }, posts: [], limited: true });
  }
  const u = publicUser(row, viewerId);
  const posts = db
    .prepare(
      `SELECT * FROM posts WHERE user_id = ? AND is_hidden = 0 AND shared_from_id IS NULL ORDER BY created_at DESC LIMIT 50`,
    )
    .all(id);
  const isSelf = viewerId === id;
  const isFriend = (u as any).friendship === 'friends';
  const canSee = isSelf || !row.is_private || isFriend;
  res.json({
    user: u,
    posts: canSee
      ? posts.filter((p: any) => isSelf || isFriend || p.privacy === 'public')
      : [],
    limited: !canSee,
    is_self: isSelf,
    blocked: viewerId ? !!(db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(viewerId, id)) : false,
  });
});

router.patch('/users/me', requireAuth, (req, res) => {
  const body = req.body || {};
  const sets: string[] = [];
  const params: any[] = [];
  const str = (v: any, max: number) => String(v ?? '').trim().slice(0, max);

  if (typeof body.first_name === 'string') {
    if (!body.first_name.trim()) throw new HttpError(400, 'First name cannot be empty');
    sets.push('first_name = ?'); params.push(str(body.first_name, 60));
  }
  if (typeof body.last_name === 'string') {
    if (!body.last_name.trim()) throw new HttpError(400, 'Last name cannot be empty');
    sets.push('last_name = ?'); params.push(str(body.last_name, 60));
  }
  if (typeof body.username === 'string' && body.username !== req.user!.username) {
    const uname = str(body.username, 24);
    if (!/^[a-zA-Z0-9_.]{3,24}$/.test(uname)) throw new HttpError(400, 'Username must be 3-24 characters (letters, numbers, _ .)');
    const taken = db.prepare('SELECT id FROM users WHERE username = ? AND id <> ?').get(uname, req.user!.id);
    if (taken) throw new HttpError(409, 'Username is already taken', 'USERNAME_TAKEN');
    sets.push('username = ?'); params.push(uname);
  }
  if (typeof body.email === 'string' && body.email.trim().toLowerCase() !== req.user!.email.toLowerCase()) {
    const email = str(body.email, 160).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Valid email is required');
    const taken = db.prepare('SELECT id FROM users WHERE email = ? AND id <> ?').get(email, req.user!.id);
    if (taken) throw new HttpError(409, 'Email is already registered', 'EMAIL_TAKEN');
    sets.push('email = ?', 'email_verified = 0'); params.push(email);
  }
  if (typeof body.bio === 'string') { sets.push('bio = ?'); params.push(str(body.bio, 500)); }
  if (typeof body.location === 'string') { sets.push('location = ?'); params.push(str(body.location, 100)); }
  if (typeof body.dob === 'string') { sets.push('dob = ?'); params.push(str(body.dob, 20)); }
  if (typeof body.is_private === 'boolean') { sets.push('is_private = ?'); params.push(body.is_private ? 1 : 0); }
  if (typeof body.avatar === 'string' && body.avatar.startsWith('/uploads/')) { sets.push('avatar = ?'); params.push(str(body.avatar, 300)); }
  if (typeof body.cover === 'string' && body.cover.startsWith('/uploads/')) { sets.push('cover = ?'); params.push(str(body.cover, 300)); }
  if (body.avatar === null) { sets.push('avatar = NULL'); }

  if (sets.length) {
    params.push(req.user!.id);
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as any;
  res.json({ user: publicUser(row, row.id) });
});

router.get('/users/me/settings', requireAuth, (req, res) => {
  let s = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.user!.id) as any;
  if (!s) {
    db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(req.user!.id);
    s = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.user!.id);
  }
  res.json({ settings: s });
});

router.patch('/users/me/settings', requireAuth, (req, res) => {
  const b = req.body || {};
  const allowedBool = ['notify_messages', 'notify_calls', 'notify_likes', 'notify_comments', 'notify_followers', 'notify_live', 'notify_gifts', 'notify_battle', 'two_factor'];
  const allowedStr: Record<string, string[]> = {
    theme: ['dark', 'light', 'neon'],
    language: ['en', 'mk', 'es', 'fr', 'de', 'ar'],
    font_size: ['small', 'normal', 'large'],
    who_can_message: ['everyone', 'friends', 'followers', 'none'],
    who_can_call: ['everyone', 'friends', 'followers', 'none'],
    who_can_see_posts: ['everyone', 'friends', 'followers'],
    who_can_see_friends: ['everyone', 'friends'],
  };
  const sets: string[] = [];
  const params: any[] = [];
  for (const k of allowedBool) {
    if (k in b) { sets.push(`${k} = ?`); params.push(b[k] ? 1 : 0); }
  }
  for (const [k, vals] of Object.entries(allowedStr)) {
    if (k in b) {
      if (!vals.includes(String(b[k]))) throw new HttpError(400, `Invalid value for ${k}`);
      sets.push(`${k} = ?`); params.push(String(b[k]));
    }
  }
  db.prepare('INSERT OR IGNORE INTO user_settings (user_id) VALUES (?)').run(req.user!.id);
  if (sets.length) {
    params.push(req.user!.id);
    db.prepare(`UPDATE user_settings SET ${sets.join(', ')} WHERE user_id = ?`).run(...params);
  }
  if (b.theme) db.prepare('UPDATE users SET theme_dummy = 1 WHERE 0').run?.();
  const s = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.user!.id);
  res.json({ settings: s });
});

// ---------- Account security ----------
router.get('/users/me/sessions', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT token, created_at, expires_at, ua, ip, remember FROM sessions WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.user!.id) as any[];
  res.json({
    sessions: rows.map((s) => ({ ...s, token: s.token.slice(0, 8) + '…', current: s.token === req.sessionToken })),
  });
});

router.post('/users/me/sessions/logout-others', requireAuth, (req, res) => {
  const info = db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(req.user!.id, req.sessionToken || '');
  res.json({ removed: info.changes });
});

router.get('/users/me/login-history', requireAuth, (req, res) => {
  res.json({ history: db.prepare('SELECT * FROM login_history WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').all(req.user!.id) });
});

router.post('/users/me/password', requireAuth, async (req, res) => {
  const { current_password, new_password } = req.body || {};
  const bcrypt = (await import('bcryptjs')).default;
  const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as any;
  if (!(await bcrypt.compare(String(current_password || ''), u.password_hash))) throw new HttpError(400, 'Current password is incorrect');
  if (String(new_password || '').length < 8) throw new HttpError(400, 'New password must be at least 8 characters');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(await bcrypt.hash(new_password, 10), req.user!.id);
  res.json({ ok: true });
});

router.post('/users/me/deactivate', requireAuth, (req, res) => {
  if (req.body?.confirm !== true) throw new HttpError(400, 'Confirmation required');
  db.prepare("UPDATE users SET status = 'deactivated' WHERE id = ?").run(req.user!.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.user!.id);
  res.clearCookie('roma_session', { path: '/' });
  res.json({ ok: true });
});

router.delete('/users/me', requireAuth, async (req, res) => {
  const bcrypt = (await import('bcryptjs')).default;
  const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as any;
  const ok = await bcrypt.compare(String(req.body?.password || ''), u.password_hash);
  if (!ok) throw new HttpError(400, 'Password is incorrect');
  db.prepare('DELETE FROM users WHERE id = ?').run(req.user!.id);
  res.clearCookie('roma_session', { path: '/' });
  res.json({ ok: true });
});

// ---------- Friends & follows ----------
router.get('/friends', requireAuth, (req, res) => {
  const me = req.user!.id;
  const friends = db
    .prepare(
      `SELECT u.* FROM friendships f JOIN users u ON u.id = CASE WHEN f.requester_id = ? THEN f.addressee_id ELSE f.requester_id END
       WHERE f.status = 'accepted' AND (f.requester_id = ? OR f.addressee_id = ?) ORDER BY u.first_name`,
    )
    .all(me, me, me) as any[];
  const incoming = db
    .prepare(
      `SELECT f.id request_id, f.created_at, u.* FROM friendships f JOIN users u ON u.id = f.requester_id
       WHERE f.addressee_id = ? AND f.status = 'pending' ORDER BY f.created_at DESC`,
    )
    .all(me) as any[];
  const outgoing = db
    .prepare(
      `SELECT f.id request_id, f.created_at, u.* FROM friendships f JOIN users u ON u.id = f.addressee_id
       WHERE f.requester_id = ? AND f.status = 'pending' ORDER BY f.created_at DESC`,
    )
    .all(me) as any[];
  const online = new Set(onlineUserIds());
  const strip = (u: any) => ({ ...publicUser(u, me), online: online.has(u.id), request_id: u.request_id });
  res.json({ friends: friends.map(strip), incoming: incoming.map(strip), outgoing: outgoing.map(strip) });
});

router.post('/friends/request/:id', requireAuth, (req, res) => {
  const target = parseId(req.params.id);
  if (target === req.user!.id) throw new HttpError(400, 'You cannot add yourself');
  if (isBlockedBetween(req.user!.id, target)) throw new HttpError(403, 'This user is unavailable');
  const exists = db
    .prepare('SELECT * FROM friendships WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)')
    .get(req.user!.id, target, target, req.user!.id) as any;
  if (exists) {
    if (exists.status === 'accepted') return res.json({ status: 'already_friends' });
    if (exists.requester_id === target && exists.status === 'pending') {
      db.prepare("UPDATE friendships SET status = 'accepted' WHERE id = ?").run(exists.id);
      notify(target, 'friend_accepted', req.user!.id, req.user!.id, 'accepted your friend request');
      res.json({ status: 'accepted' });
      return;
    }
    if (exists.requester_id === req.user!.id && exists.status === 'pending') return res.json({ status: 'already_requested' });
    db.prepare("UPDATE friendships SET requester_id = ?, addressee_id = ?, status = 'pending', created_at = ? WHERE id = ?").run(
      req.user!.id, target, now(), exists.id,
    );
  } else {
    db.prepare("INSERT INTO friendships (requester_id, addressee_id, status, created_at) VALUES (?,?,'pending',?)").run(req.user!.id, target, now());
  }
  notify(target, 'friend_request', req.user!.id, req.user!.id, 'sent you a friend request');
  res.json({ status: 'pending' });
});

router.post('/friends/respond/:id', requireAuth, (req, res) => {
  const requestId = parseId(req.params.id);
  const action = String(req.body?.action || '');
  const f = db.prepare('SELECT * FROM friendships WHERE id = ? AND addressee_id = ?').get(requestId, req.user!.id) as any;
  if (!f) throw new HttpError(404, 'Friend request not found');
  if (action === 'accept') {
    db.prepare("UPDATE friendships SET status = 'accepted' WHERE id = ?").run(requestId);
    notify(f.requester_id, 'friend_accepted', req.user!.id, req.user!.id, 'accepted your friend request');
  } else if (action === 'decline' || action === 'cancel') {
    db.prepare('DELETE FROM friendships WHERE id = ?').run(requestId);
  } else throw new HttpError(400, 'Invalid action');
  res.json({ ok: true });
});

router.post('/friends/cancel/:id', requireAuth, (req, res) => {
  const id = parseId(req.params.id);
  db.prepare('DELETE FROM friendships WHERE id = ? AND requester_id = ?').run(id, req.user!.id);
  res.json({ ok: true });
});

router.delete('/friends/:id', requireAuth, (req, res) => {
  const target = parseId(req.params.id);
  db.prepare(
    "DELETE FROM friendships WHERE status IN ('accepted','pending') AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))",
  ).run(req.user!.id, target, target, req.user!.id);
  res.json({ ok: true });
});

router.post('/follow/:id', requireAuth, (req, res) => {
  const target = parseId(req.params.id);
  if (target === req.user!.id) throw new HttpError(400, 'You cannot follow yourself');
  if (isBlockedBetween(req.user!.id, target)) throw new HttpError(403, 'This user is unavailable');
  const info = db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?,?,?)').run(req.user!.id, target, now());
  if (info.changes > 0) notify(target, 'follow', req.user!.id, req.user!.id, 'started following you');
  res.json({ following: true });
});

router.delete('/follow/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(req.user!.id, parseId(req.params.id));
  res.json({ following: false });
});

router.get('/users/:id/followers', (req, res) => {
  const id = parseId(req.params.id);
  const rows = db.prepare('SELECT u.* FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.following_id = ? LIMIT 200').all(id);
  res.json({ users: rows.map((u) => publicUser(u, req.user?.id)) });
});

router.get('/users/:id/following', (req, res) => {
  const id = parseId(req.params.id);
  const rows = db.prepare('SELECT u.* FROM follows f JOIN users u ON u.id = f.following_id WHERE f.follower_id = ? LIMIT 200').all(id);
  res.json({ users: rows.map((u) => publicUser(u, req.user?.id)) });
});

router.get('/suggestions', requireAuth, (req, res) => {
  const me = req.user!.id;
  const rows = db
    .prepare(
      `SELECT u.* FROM users u
       WHERE u.id <> ? AND u.status = 'active'
         AND u.id NOT IN (SELECT following_id FROM follows WHERE follower_id = ?)
         AND u.id NOT IN (SELECT CASE WHEN requester_id = ? THEN addressee_id ELSE requester_id END FROM friendships WHERE requester_id = ? OR addressee_id = ?)
         AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
         AND u.id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
       ORDER BY (SELECT COUNT(*) FROM follows WHERE following_id = u.id) DESC, u.created_at DESC LIMIT 12`,
    )
    .all(me, me, me, me, me, me, me);
  res.json({ users: rows.map((u) => publicUser(u, me)) });
});

// ---------- Blocks ----------
router.get('/blocks', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT u.* FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ?').all(req.user!.id);
  res.json({ users: rows.map((u) => publicUser(u, req.user!.id)) });
});

router.post('/blocks/:id', requireAuth, (req, res) => {
  const target = parseId(req.params.id);
  if (target === req.user!.id) throw new HttpError(400, 'You cannot block yourself');
  db.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)').run(req.user!.id, target, now());
  db.prepare('DELETE FROM follows WHERE (follower_id = ? AND following_id = ?) OR (follower_id = ? AND following_id = ?)').run(
    req.user!.id, target, target, req.user!.id,
  );
  db.prepare(
    "DELETE FROM friendships WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)",
  ).run(req.user!.id, target, target, req.user!.id);
  res.json({ blocked: true });
});

router.delete('/blocks/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(req.user!.id, parseId(req.params.id));
  res.json({ blocked: false });
});

// ---------- Reports ----------
router.post('/reports', requireAuth, (req, res) => {
  const { target_type, target_id, reason, details } = req.body || {};
  const types = ['user', 'post', 'comment', 'video', 'live', 'message', 'group', 'story'];
  if (!types.includes(String(target_type))) throw new HttpError(400, 'Invalid report type');
  if (!reason) throw new HttpError(400, 'Reason is required');
  const info = db
    .prepare('INSERT INTO reports (reporter_id, target_type, target_id, reason, details, created_at) VALUES (?,?,?,?,?,?)')
    .run(req.user!.id, target_type, parseId(target_id), String(reason).slice(0, 120), String(details || '').slice(0, 1000), now());
  res.json({ reported: true, id: Number(info.lastInsertRowid) });
});

export default router;
