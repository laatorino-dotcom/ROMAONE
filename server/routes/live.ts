import { Router } from 'express';
import { db, now, getSetting } from '../db';
import { requireAuth, isBlockedBetween } from '../auth';
import { HttpError, parseId, rateLimit, asyncHandler } from '../util';
import { notify } from '../economy';
import { pushChannel, pushUser } from '../realtime';

const router = Router();

const MAX_GUESTS = 8;
const MAX_CALL_PARTICIPANTS = 8;
const RING_TIMEOUT_MS = 45000;

function mini(id: number) {
  if (!id) return null;
  const u = db
    .prepare(
      `SELECT u.id, u.first_name, u.last_name, u.username, u.avatar, u.is_verified, u.creator_level, u.creator_rank, u.creator_color
       FROM users u WHERE u.id = ?`,
    )
    .get(id) as any;
  if (!u) return null;
  const cp = db.prepare('SELECT points FROM creator_points WHERE user_id = ?').get(id) as any;
  const lv = db.prepare('SELECT * FROM creator_levels WHERE points_required <= ? ORDER BY points_required DESC LIMIT 1').get(cp?.points || 0) as any;
  return {
    id: u.id,
    first_name: u.first_name,
    last_name: u.last_name,
    username: u.username,
    avatar: u.avatar,
    is_verified: !!u.is_verified,
    creator_level: lv?.level || 0,
    creator_rank: lv?.rank_name || 'New Creator',
  };
}

/* ------------------------------------------------------------------ */
/*                               LIVE                                  */
/* ------------------------------------------------------------------ */

function streamView(s: any, viewerId?: number) {
  if (!s) return null;
  const viewers = (
    db.prepare('SELECT COUNT(*) c FROM live_viewers WHERE stream_id = ? AND left_at IS NULL AND user_id != ?').get(s.id, s.host_id) as any
  ).c;
  const liked = viewerId ? !!db.prepare('SELECT 1 FROM live_likes WHERE stream_id = ? AND user_id = ?').get(s.id, viewerId) : false;
  const following = viewerId
    ? !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, s.host_id)
    : false;
  const mod = viewerId ? !!db.prepare('SELECT 1 FROM live_moderators WHERE stream_id = ? AND user_id = ?').get(s.id, viewerId) : false;
  const guest = viewerId
    ? (db.prepare("SELECT 1 FROM live_guests WHERE stream_id = ? AND user_id = ? AND status = 'accepted'").get(s.id, viewerId) as any)
    : null;
  return {
    id: s.id,
    host_id: s.host_id,
    host: mini(s.host_id),
    title: s.title,
    description: s.description,
    cover: s.cover,
    privacy: s.privacy,
    allow_comments: !!s.allow_comments,
    allow_guests: !!s.allow_guests,
    status: s.status,
    started_at: s.started_at,
    ended_at: s.ended_at,
    peak_viewers: s.peak_viewers,
    total_viewers: s.total_viewers,
    likes: s.likes,
    gifts_received: s.gifts_received,
    points: s.points,
    viewers,
    liked,
    is_following: following,
    is_host: viewerId === s.host_id,
    is_moderator: mod,
    is_guest: !!guest,
    duration_sec: Math.max(0, Math.round(((s.ended_at || now()) - s.started_at) / 1000)),
  };
}

function getStream(id: number) {
  const s = db.prepare('SELECT * FROM live_streams WHERE id = ?').get(id) as any;
  if (!s) throw new HttpError(404, 'LIVE stream not found');
  return s;
}

function guestList(streamId: number) {
  return (db.prepare('SELECT * FROM live_guests WHERE stream_id = ?').all(streamId) as any[]).map((g) => ({
    id: g.id,
    stream_id: g.stream_id,
    user_id: g.user_id,
    status: g.status,
    created_at: g.created_at,
    user: mini(g.user_id),
  }));
}

function commentView(c: any) {
  return { id: c.id, stream_id: c.stream_id, user_id: c.user_id, user: mini(c.user_id), content: c.content, created_at: c.created_at };
}

function isStreamMod(stream: any, userId: number) {
  if (stream.host_id === userId) return true;
  if (db.prepare('SELECT 1 FROM live_moderators WHERE stream_id = ? AND user_id = ?').get(stream.id, userId)) return true;
  const u = db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as any;
  return u?.role === 'admin';
}

function viewerCount(streamId: number, hostId: number) {
  return (db.prepare('SELECT COUNT(*) c FROM live_viewers WHERE stream_id = ? AND left_at IS NULL AND user_id != ?').get(streamId, hostId) as any).c;
}

router.get('/live', asyncHandler(async (req, res) => {
  const active = db.prepare("SELECT * FROM live_streams WHERE status = 'live' ORDER BY started_at DESC LIMIT 40").all() as any[];
  const recent = db.prepare("SELECT * FROM live_streams WHERE status = 'ended' ORDER BY ended_at DESC LIMIT 12").all() as any[];
  res.json({
    live: active.map((s) => streamView(s, req.user?.id)),
    recent: recent.map((s) => streamView(s, req.user?.id)),
  });
}));

router.get('/live/me/history', requireAuth, asyncHandler(async (req, res) => {
  const rows = db
    .prepare('SELECT * FROM live_streams WHERE host_id = ? ORDER BY started_at DESC LIMIT 50')
    .all(req.user!.id) as any[];
  res.json({
    history: rows.map((s) => ({
      id: s.id,
      title: s.title,
      cover: s.cover,
      status: s.status,
      started_at: s.started_at,
      ended_at: s.ended_at,
      total_viewers: s.total_viewers,
      peak_viewers: s.peak_viewers,
      likes: s.likes,
      gifts_received: s.gifts_received,
      points: s.points,
      duration_sec: Math.max(0, Math.round(((s.ended_at || now()) - s.started_at) / 1000)),
    })),
  });
}));

router.post('/live/start', requireAuth, rateLimit('live-start', 10, 60000), asyncHandler(async (req, res) => {
  const me = req.user!;
  if (me.status !== 'active') throw new HttpError(403, 'Your account cannot start a LIVE stream');
  const existing = db.prepare("SELECT id FROM live_streams WHERE host_id = ? AND status = 'live'").get(me.id);
  if (existing) throw new HttpError(400, 'You already have an active LIVE stream');
  const body = req.body || {};
  const title = String(body.title || '').trim();
  if (title.length < 2 || title.length > 120) throw new HttpError(400, 'Title must be 2–120 characters');
  const privacy = ['public', 'friends', 'followers'].includes(body.privacy) ? body.privacy : 'public';
  const ts = now();
  const info = db
    .prepare(
      `INSERT INTO live_streams (host_id, title, description, cover, privacy, allow_comments, allow_guests, status, started_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      me.id,
      title,
      String(body.description || '').trim().slice(0, 500),
      typeof body.cover === 'string' && body.cover ? body.cover.slice(0, 500) : null,
      privacy,
      body.allow_comments === false ? 0 : 1,
      body.allow_guests === false ? 0 : 1,
      'live',
      ts,
    );
  const id = Number(info.lastInsertRowid);
  const row = getStream(id);
  const view = streamView(row, me.id);
  pushChannel('feed:live', { type: 'live:started', stream: view });
  const followers = db.prepare('SELECT follower_id FROM follows WHERE following_id = ? LIMIT 300').all(me.id) as any[];
  for (const f of followers) {
    const s = db.prepare('SELECT notify_live FROM user_settings WHERE user_id = ?').get(f.follower_id) as any;
    if (s && s.notify_live === 0) continue;
    notify(f.follower_id, 'live', me.id, id, `is LIVE: ${title}`);
  }
  res.json({ stream: view });
}));

router.get('/live/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  const viewerId = req.user?.id;
  const moderators = (db.prepare('SELECT user_id FROM live_moderators WHERE stream_id = ?').all(id) as any[]).map((m) => mini(m.user_id));
  const battle = db
    .prepare("SELECT * FROM battles WHERE stream_id = ? AND status IN ('invited','live') ORDER BY id DESC LIMIT 1")
    .get(id) as any;
  res.json({
    stream: streamView(s, viewerId),
    guests: guestList(id),
    moderators,
    battle: battle ? battleView(battle, viewerId) : null,
  });
}));

router.post('/live/:id/end', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.host_id !== req.user!.id) throw new HttpError(403, 'Only the host can end this LIVE stream');
  if (s.status !== 'live') throw new HttpError(400, 'This LIVE stream already ended');
  const ts = now();
  db.prepare("UPDATE live_streams SET status = 'ended', ended_at = ? WHERE id = ? AND status = 'live'").run(ts, id);
  db.prepare('UPDATE live_viewers SET left_at = ? WHERE stream_id = ? AND left_at IS NULL').run(ts, id);
  // Open battles on this stream end automatically.
  const openBattles = db.prepare("SELECT id FROM battles WHERE stream_id = ? AND status = 'live'").all(id) as any[];
  for (const b of openBattles) finalizeBattle(b.id, b.host_id === s.host_id ? 'opponent' : 'host');
  db.prepare("UPDATE battles SET status = 'cancelled', ended_at = ? WHERE stream_id = ? AND status = 'invited'").run(ts, id);
  const updated = getStream(id);
  const view = streamView(updated, req.user!.id);
  pushChannel(`live:${id}`, { type: 'live:ended', stream: view });
  pushChannel('feed:live', { type: 'live:ended', id });
  res.json({ stream: view });
}));

router.post('/live/:id/join', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.status !== 'live') throw new HttpError(400, 'This LIVE stream has ended');
  const me = req.user!.id;
  if (s.host_id === me) return res.json({ stream: streamView(s, me) });
  const existing = db.prepare('SELECT * FROM live_viewers WHERE stream_id = ? AND user_id = ?').get(id, me) as any;
  if (!existing) {
    db.prepare('INSERT INTO live_viewers (stream_id, user_id, joined_at, left_at) VALUES (?,?,?,NULL)').run(id, me, now());
    db.prepare('UPDATE live_streams SET total_viewers = total_viewers + 1 WHERE id = ?').run(id);
  } else if (existing.left_at) {
    db.prepare('UPDATE live_viewers SET left_at = NULL WHERE stream_id = ? AND user_id = ?').run(id, me);
  }
  const count = viewerCount(id, s.host_id);
  db.prepare('UPDATE live_streams SET peak_viewers = MAX(peak_viewers, ?) WHERE id = ?').run(count, id);
  pushChannel(`live:${id}`, { type: 'live:viewers', id, viewers: count });
  res.json({ stream: streamView(getStream(id), me) });
}));

router.post('/live/:id/leave', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  const me = req.user!.id;
  db.prepare('UPDATE live_viewers SET left_at = ? WHERE stream_id = ? AND user_id = ? AND left_at IS NULL').run(now(), id, me);
  const count = viewerCount(id, s.host_id);
  pushChannel(`live:${id}`, { type: 'live:viewers', id, viewers: count });
  res.json({ ok: true, viewers: count });
}));

router.get('/live/:id/viewers', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (!isStreamMod(s, req.user!.id)) throw new HttpError(403, 'Only the host or moderators can see viewers');
  const rows = db
    .prepare('SELECT user_id, joined_at FROM live_viewers WHERE stream_id = ? AND left_at IS NULL ORDER BY joined_at DESC LIMIT 200')
    .all(id) as any[];
  res.json({ viewers: rows.map((v) => ({ user: mini(v.user_id), joined_at: v.joined_at })) });
}));

router.post('/live/:id/like', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.status !== 'live') throw new HttpError(400, 'This LIVE stream has ended');
  const me = req.user!.id;
  const existing = db.prepare('SELECT 1 FROM live_likes WHERE stream_id = ? AND user_id = ?').get(id, me);
  let liked: boolean;
  if (existing) {
    db.prepare('DELETE FROM live_likes WHERE stream_id = ? AND user_id = ?').run(id, me);
    db.prepare('UPDATE live_streams SET likes = MAX(0, likes - 1) WHERE id = ?').run(id);
    liked = false;
  } else {
    db.prepare('INSERT INTO live_likes (stream_id, user_id, created_at) VALUES (?,?,?)').run(id, me, now());
    db.prepare('UPDATE live_streams SET likes = likes + 1 WHERE id = ?').run(id);
    liked = true;
  }
  const likes = (db.prepare('SELECT likes FROM live_streams WHERE id = ?').get(id) as any).likes;
  pushChannel(`live:${id}`, { type: 'live:likes', id, likes }, me);
  res.json({ likes, liked });
}));

router.get('/live/:id/comments', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  getStream(id);
  const rows = db.prepare('SELECT * FROM live_comments WHERE stream_id = ? AND deleted = 0 ORDER BY id DESC LIMIT 150').all(id) as any[];
  res.json({ comments: rows.reverse().map(commentView) });
}));

router.post('/live/:id/comments', requireAuth, rateLimit('live-comment', 30, 10000), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.status !== 'live') throw new HttpError(400, 'This LIVE stream has ended');
  if (!s.allow_comments) throw new HttpError(403, 'Comments are disabled for this LIVE stream');
  const me = req.user!.id;
  if (db.prepare('SELECT 1 FROM live_muted WHERE stream_id = ? AND user_id = ?').get(id, me)) {
    throw new HttpError(403, 'You have been muted in this LIVE stream');
  }
  if (isBlockedBetween(s.host_id, me) && s.host_id !== me) throw new HttpError(403, 'You cannot interact with this streamer');
  const content = String(req.body?.content || '').trim().slice(0, 500);
  if (!content) throw new HttpError(400, 'Comment cannot be empty');
  const ts = now();
  const info = db.prepare('INSERT INTO live_comments (stream_id, user_id, content, created_at) VALUES (?,?,?,?)').run(id, me, content, ts);
  const row = db.prepare('SELECT * FROM live_comments WHERE id = ?').get(info.lastInsertRowid);
  const view = commentView(row);
  pushChannel(`live:${id}`, { type: 'live:comment', comment: view });
  res.json({ comment: view });
}));

router.delete('/live/:id/comments/:cid', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const cid = parseId(req.params.cid);
  const s = getStream(id);
  if (!isStreamMod(s, req.user!.id)) throw new HttpError(403, 'Only the host or moderators can delete comments');
  const c = db.prepare('SELECT * FROM live_comments WHERE id = ? AND stream_id = ?').get(cid, id) as any;
  if (!c) throw new HttpError(404, 'Comment not found');
  db.prepare('UPDATE live_comments SET deleted = 1 WHERE id = ?').run(cid);
  pushChannel(`live:${id}`, { type: 'live:comment-deleted', id: cid, stream_id: id });
  res.json({ ok: true });
}));

router.post('/live/:id/moderators', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.host_id !== req.user!.id && !isStreamMod(s, req.user!.id)) throw new HttpError(403, 'Only the host can manage moderators');
  const uid = parseId(req.body?.user_id);
  if (uid === s.host_id) throw new HttpError(400, 'The host is already in control');
  const target = db.prepare('SELECT id, status FROM users WHERE id = ?').get(uid) as any;
  if (!target || target.status !== 'active') throw new HttpError(404, 'User not available');
  db.prepare('INSERT OR IGNORE INTO live_moderators (stream_id, user_id) VALUES (?,?)').run(id, uid);
  notify(uid, 'live_moderator', req.user!.id, id, `appointed you as a LIVE moderator for "${s.title}"`);
  pushUser(uid, { type: 'live:moderator', stream_id: id });
  pushChannel(`live:${id}`, { type: 'live:moderators', id });
  res.json({ ok: true });
}));

router.delete('/live/:id/moderators/:userId', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.host_id !== req.user!.id) throw new HttpError(403, 'Only the host can remove moderators');
  const uid = parseId(req.params.userId);
  db.prepare('DELETE FROM live_moderators WHERE stream_id = ? AND user_id = ?').run(id, uid);
  pushChannel(`live:${id}`, { type: 'live:moderators', id });
  res.json({ ok: true });
}));

router.post('/live/:id/mute', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (!isStreamMod(s, req.user!.id)) throw new HttpError(403, 'Only the host or moderators can mute viewers');
  const uid = parseId(req.body?.user_id);
  if (uid === s.host_id) throw new HttpError(400, 'You cannot mute the host');
  const muted = req.body?.muted !== false;
  if (muted) db.prepare('INSERT OR IGNORE INTO live_muted (stream_id, user_id) VALUES (?,?)').run(id, uid);
  else db.prepare('DELETE FROM live_muted WHERE stream_id = ? AND user_id = ?').run(id, uid);
  pushChannel(`live:${id}`, { type: 'live:mute', id, user_id: uid, muted });
  pushUser(uid, { type: 'live:muted', stream_id: id, muted });
  res.json({ ok: true });
}));

router.post('/live/:id/kick', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (!isStreamMod(s, req.user!.id)) throw new HttpError(403, 'Only the host or moderators can remove viewers');
  const uid = parseId(req.body?.user_id);
  if (uid === s.host_id) throw new HttpError(400, 'You cannot remove the host');
  db.prepare('UPDATE live_viewers SET left_at = ? WHERE stream_id = ? AND user_id = ? AND left_at IS NULL').run(now(), id, uid);
  pushUser(uid, { type: 'live:kicked', stream_id: id });
  pushChannel(`live:${id}`, { type: 'live:viewers', id, viewers: viewerCount(id, s.host_id) });
  res.json({ ok: true });
}));

/* -------------------------- LIVE GUESTS -------------------------- */

function pushGuests(streamId: number) {
  pushChannel(`live:${streamId}`, { type: 'live:guests', stream_id: streamId, guests: guestList(streamId) });
}

router.post('/live/:id/guests/invite', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.host_id !== req.user!.id) throw new HttpError(403, 'Only the host can invite guests');
  if (s.status !== 'live') throw new HttpError(400, 'This LIVE stream has ended');
  if (!s.allow_guests) throw new HttpError(400, 'Guests are disabled for this LIVE stream');
  const uid = parseId(req.body?.user_id);
  if (uid === s.host_id) throw new HttpError(400, 'You are the host');
  if (isBlockedBetween(s.host_id, uid)) throw new HttpError(400, 'You cannot invite this user');
  const target = db.prepare('SELECT id, status FROM users WHERE id = ?').get(uid) as any;
  if (!target || target.status !== 'active') throw new HttpError(404, 'User not available');
  const existing = db.prepare('SELECT * FROM live_guests WHERE stream_id = ? AND user_id = ?').get(id, uid) as any;
  if (existing?.status === 'accepted') throw new HttpError(400, 'This user is already a guest');
  const accepted = (db.prepare("SELECT COUNT(*) c FROM live_guests WHERE stream_id = ? AND status = 'accepted'").get(id) as any).c;
  if (accepted >= MAX_GUESTS) throw new HttpError(400, `A LIVE stream supports up to ${MAX_GUESTS} guests`);
  if (existing) db.prepare("UPDATE live_guests SET status = 'invited', created_at = ? WHERE id = ?").run(now(), existing.id);
  else db.prepare("INSERT INTO live_guests (stream_id, user_id, status, created_at) VALUES (?,?,'invited',?)").run(id, uid, now());
  notify(uid, 'live_guest_invite', req.user!.id, id, `invited you as a LIVE guest on "${s.title}"`);
  pushUser(uid, { type: 'live:guest-invite', stream: streamView(s, uid) });
  pushGuests(id);
  res.json({ guests: guestList(id) });
}));

router.post('/live/:id/guests/accept', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.status !== 'live') throw new HttpError(400, 'This LIVE stream has ended');
  const me = req.user!.id;
  const g = db.prepare('SELECT * FROM live_guests WHERE stream_id = ? AND user_id = ?').get(id, me) as any;
  if (!g || g.status !== 'invited') throw new HttpError(400, 'No pending guest invitation');
  const accepted = (db.prepare("SELECT COUNT(*) c FROM live_guests WHERE stream_id = ? AND status = 'accepted'").get(id) as any).c;
  if (accepted >= MAX_GUESTS) throw new HttpError(400, `A LIVE stream supports up to ${MAX_GUESTS} guests`);
  db.prepare("UPDATE live_guests SET status = 'accepted' WHERE id = ?").run(g.id);
  notify(s.host_id, 'live_guest', me, id, `accepted your invitation as a LIVE guest on "${s.title}"`);
  pushGuests(id);
  pushChannel(`live:${id}`, { type: 'live:guest-joined', stream_id: id, user_id: me, user: mini(me) });
  pushUser(s.host_id, { type: 'live:guest-joined', stream_id: id, user_id: me, user: mini(me) });
  res.json({ guests: guestList(id) });
}));

router.post('/live/:id/guests/decline', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  getStream(id);
  const me = req.user!.id;
  const g = db.prepare('SELECT * FROM live_guests WHERE stream_id = ? AND user_id = ?').get(id, me) as any;
  if (!g || g.status !== 'invited') throw new HttpError(400, 'No pending guest invitation');
  db.prepare("UPDATE live_guests SET status = 'declined' WHERE id = ?").run(g.id);
  pushGuests(id);
  res.json({ guests: guestList(id) });
}));

router.post('/live/:id/guests/leave', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  getStream(id);
  const me = req.user!.id;
  const g = db.prepare("SELECT * FROM live_guests WHERE stream_id = ? AND user_id = ? AND status = 'accepted'").get(id, me) as any;
  if (!g) throw new HttpError(400, 'You are not a guest on this LIVE stream');
  db.prepare("UPDATE live_guests SET status = 'left' WHERE id = ?").run(g.id);
  pushGuests(id);
  pushChannel(`live:${id}`, { type: 'live:guest-left', stream_id: id, user_id: me });
  res.json({ guests: guestList(id) });
}));

router.delete('/live/:id/guests/:userId', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const s = getStream(id);
  if (s.host_id !== req.user!.id) throw new HttpError(403, 'Only the host can remove guests');
  const uid = parseId(req.params.userId);
  const g = db.prepare('SELECT * FROM live_guests WHERE stream_id = ? AND user_id = ?').get(id, uid) as any;
  if (!g) throw new HttpError(404, 'Guest not found');
  db.prepare("UPDATE live_guests SET status = 'removed' WHERE id = ?").run(g.id);
  pushUser(uid, { type: 'live:guest-removed', stream_id: id });
  pushGuests(id);
  pushChannel(`live:${id}`, { type: 'live:guest-left', stream_id: id, user_id: uid });
  res.json({ guests: guestList(id) });
}));

/* ------------------------------------------------------------------ */
/*                              BATTLES                                */
/* ------------------------------------------------------------------ */

function battleView(b: any, viewerId?: number) {
  if (!b) return null;
  const s = b.stream_id ? (db.prepare('SELECT * FROM live_streams WHERE id = ?').get(b.stream_id) as any) : null;
  return {
    id: b.id,
    host_id: b.host_id,
    opponent_id: b.opponent_id,
    stream_id: b.stream_id,
    status: b.status,
    host_score: b.host_score,
    opponent_score: b.opponent_score,
    winner_side: b.winner_side,
    duration_sec: b.duration_sec,
    created_at: b.created_at,
    started_at: b.started_at,
    ended_at: b.ended_at,
    host: mini(b.host_id),
    opponent: mini(b.opponent_id),
    stream: s ? { id: s.id, title: s.title, cover: s.cover, status: s.status } : null,
    is_host: viewerId === b.host_id,
    is_opponent: viewerId === b.opponent_id,
    is_participant: viewerId === b.host_id || viewerId === b.opponent_id,
  };
}

export function finalizeBattle(battleId: number, forcedWinner?: 'host' | 'opponent') {
  const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(battleId) as any;
  if (!b || b.status !== 'live') return b;
  const winner: 'host' | 'opponent' | null =
    forcedWinner || (b.host_score > b.opponent_score ? 'host' : b.opponent_score > b.host_score ? 'opponent' : null);
  const ts = Math.min(now(), b.ended_at || now());
  db.prepare("UPDATE battles SET status = 'ended', winner_side = ?, ended_at = ? WHERE id = ? AND status = 'live'").run(winner, ts, battleId);
  const upd = db.prepare('SELECT * FROM battles WHERE id = ?').get(battleId) as any;
  const score = `${upd.host_score} – ${upd.opponent_score}`;
  pushChannel(`battle:${battleId}`, { type: 'battle:ended', battle: battleView(upd) });
  if (upd.stream_id) pushChannel(`live:${upd.stream_id}`, { type: 'battle:ended', battle: battleView(upd) });
  if (winner === 'host') {
    notify(upd.host_id, 'battle', upd.opponent_id, battleId, `LIVE Battle won! Final score ${score}`, true);
    notify(upd.opponent_id, 'battle', upd.host_id, battleId, `LIVE Battle lost. Final score ${score}`, true);
  } else if (winner === 'opponent') {
    notify(upd.opponent_id, 'battle', upd.host_id, battleId, `LIVE Battle won! Final score ${score}`, true);
    notify(upd.host_id, 'battle', upd.opponent_id, battleId, `LIVE Battle lost. Final score ${score}`, true);
  } else {
    notify(upd.host_id, 'battle', null, battleId, `LIVE Battle ended in a DRAW ${score}`, true);
    notify(upd.opponent_id, 'battle', null, battleId, `LIVE Battle ended in a DRAW ${score}`, true);
  }
  return upd;
}

/** Called periodically by the server to close battles whose timer has expired. */
export function sweepBattles() {
  const due = db.prepare("SELECT id FROM battles WHERE status = 'live' AND ended_at IS NOT NULL AND ended_at <= ?").all(now()) as any[];
  for (const b of due) finalizeBattle(b.id);
}

router.get('/battles/streamers', requireAuth, asyncHandler(async (req, res) => {
  const me = req.user!.id;
  const live = db.prepare("SELECT * FROM live_streams WHERE status = 'live' AND host_id != ? ORDER BY peak_viewers DESC LIMIT 30").all(me) as any[];
  const busy = new Set(
    (db.prepare("SELECT host_id, opponent_id FROM battles WHERE status = 'live'").all() as any[]).flatMap((b) => [b.host_id, b.opponent_id]),
  );
  const suggested = db
    .prepare(
      `SELECT u.* FROM users u WHERE u.id != ? AND u.status = 'active' AND u.role != 'admin'
       ORDER BY COALESCE((SELECT points FROM creator_points WHERE user_id = u.id), 0) DESC, u.id ASC LIMIT 20`,
    )
    .all(me) as any[];
  res.json({
    live: live.filter((s) => !busy.has(s.host_id)).map((s) => streamView(s, me)),
    suggested: suggested.map((u) => mini(u.id)),
  });
}));

router.get('/battles/incoming', requireAuth, asyncHandler(async (req, res) => {
  const rows = db
    .prepare("SELECT * FROM battles WHERE opponent_id = ? AND status = 'invited' ORDER BY id DESC LIMIT 20")
    .all(req.user!.id) as any[];
  res.json({ battles: rows.map((b) => battleView(b, req.user!.id)) });
}));

router.get('/battles', requireAuth, asyncHandler(async (req, res) => {
  const me = req.user!.id;
  const rows = db
    .prepare('SELECT * FROM battles WHERE host_id = ? OR opponent_id = ? ORDER BY id DESC LIMIT 40')
    .all(me, me) as any[];
  res.json({ battles: rows.map((b) => battleView(b, me)) });
}));

router.post('/battles/invite', requireAuth, rateLimit('battle-invite', 20, 60000), asyncHandler(async (req, res) => {
  const me = req.user!;
  const body = req.body || {};
  const streamId = parseId(body.stream_id);
  const opponentId = parseId(body.opponent_id);
  if (opponentId === me.id) throw new HttpError(400, 'You cannot battle yourself');
  const stream = getStream(streamId);
  if (stream.host_id !== me.id) throw new HttpError(403, 'Start the battle from your own LIVE stream');
  if (stream.status !== 'live') throw new HttpError(400, 'Go LIVE before starting a battle');
  if (isBlockedBetween(me.id, opponentId)) throw new HttpError(400, 'You cannot battle this user');
  const opponent = db.prepare('SELECT id, status FROM users WHERE id = ?').get(opponentId) as any;
  if (!opponent || opponent.status !== 'active') throw new HttpError(404, 'Opponent not available');
  const open = db
    .prepare("SELECT id FROM battles WHERE status IN ('invited','live') AND (host_id IN (?,?) OR opponent_id IN (?,?))")
    .get(me.id, opponentId, me.id, opponentId);
  if (open) throw new HttpError(400, 'You or your opponent are already in an active battle');
  const defDur = Number(getSetting('battle_duration', { seconds: 300 })?.seconds) || 300;
  const dur = Math.max(60, Math.min(1800, Number(body.duration_sec) || defDur));
  const ts = now();
  const info = db
    .prepare("INSERT INTO battles (host_id, opponent_id, stream_id, status, duration_sec, created_at) VALUES (?,?,?,'invited',?,?)")
    .run(me.id, opponentId, streamId, dur, ts);
  const id = Number(info.lastInsertRowid);
  const battle = db.prepare('SELECT * FROM battles WHERE id = ?').get(id);
  const view = battleView(battle, me.id);
  notify(opponentId, 'battle', me.id, id, `challenged you to a LIVE Battle on "${stream.title}"`);
  pushUser(opponentId, { type: 'battle:invited', battle: battleView(battle, opponentId) });
  pushChannel(`live:${streamId}`, { type: 'battle:invited', battle: view });
  res.json({ battle: view });
}));

router.get('/battles/:id', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(id) as any;
  if (!b) throw new HttpError(404, 'Battle not found');
  if (b.host_id !== req.user!.id && b.opponent_id !== req.user!.id) throw new HttpError(403, 'This battle is private');
  if (b.status === 'live' && b.ended_at && b.ended_at <= now()) finalizeBattle(id);
  const fresh = db.prepare('SELECT * FROM battles WHERE id = ?').get(id);
  res.json({ battle: battleView(fresh, req.user!.id) });
}));

router.post('/battles/:id/accept', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const me = req.user!.id;
  const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(id) as any;
  if (!b) throw new HttpError(404, 'Battle not found');
  if (b.opponent_id !== me) throw new HttpError(403, 'Only the invited opponent can accept');
  if (b.status !== 'invited') throw new HttpError(400, 'This battle invitation is no longer valid');
  const stream = getStream(b.stream_id);
  if (stream.status !== 'live') throw new HttpError(400, 'The host is no longer LIVE');
  const ts = now();
  const ends = ts + b.duration_sec * 1000;
  db.prepare("UPDATE battles SET status = 'live', started_at = ?, ended_at = ? WHERE id = ? AND status = 'invited'").run(ts, ends, id);
  const battle = db.prepare('SELECT * FROM battles WHERE id = ?').get(id);
  const view = battleView(battle);
  pushChannel(`battle:${id}`, { type: 'battle:started', battle: battleView(battle, b.host_id) });
  pushChannel(`live:${b.stream_id}`, { type: 'battle:started', battle: view });
  pushUser(b.host_id, { type: 'battle:started', battle: battleView(battle, b.host_id) });
  pushUser(b.opponent_id, { type: 'battle:started', battle: battleView(battle, b.opponent_id) });
  notify(b.host_id, 'battle', me, id, `accepted your LIVE Battle challenge on "${stream.title}"`);
  res.json({ battle: battleView(battle, me) });
}));

router.post('/battles/:id/decline', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const me = req.user!.id;
  const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(id) as any;
  if (!b) throw new HttpError(404, 'Battle not found');
  if (b.opponent_id !== me) throw new HttpError(403, 'Only the invited opponent can decline');
  if (b.status !== 'invited') throw new HttpError(400, 'This battle invitation is no longer valid');
  db.prepare("UPDATE battles SET status = 'declined', ended_at = ? WHERE id = ?").run(now(), id);
  const fresh = db.prepare('SELECT * FROM battles WHERE id = ?').get(id);
  notify(b.host_id, 'battle', me, id, 'declined your LIVE Battle challenge');
  pushChannel(`live:${b.stream_id}`, { type: 'battle:declined', battle: battleView(fresh) });
  pushUser(b.host_id, { type: 'battle:declined', battle: battleView(fresh, b.host_id) });
  res.json({ battle: battleView(fresh, me) });
}));

router.post('/battles/:id/cancel', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const me = req.user!.id;
  const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(id) as any;
  if (!b) throw new HttpError(404, 'Battle not found');
  if (b.host_id !== me && b.opponent_id !== me) throw new HttpError(403, 'Not your battle');
  if (b.status === 'invited') {
    db.prepare("UPDATE battles SET status = 'cancelled', ended_at = ? WHERE id = ?").run(now(), id);
    const fresh = db.prepare('SELECT * FROM battles WHERE id = ?').get(id);
    pushChannel(`live:${b.stream_id}`, { type: 'battle:cancelled', battle: battleView(fresh) });
    pushUser(b.opponent_id, { type: 'battle:cancelled', battle: battleView(fresh, b.opponent_id) });
    res.json({ battle: battleView(fresh, me) });
    return;
  }
  if (b.status === 'live') {
    const upd = finalizeBattle(id) || b;
    res.json({ battle: battleView(upd, me) });
    return;
  }
  throw new HttpError(400, 'This battle already finished');
}));

router.post('/battles/:id/rematch', requireAuth, rateLimit('battle-invite', 20, 60000), asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const me = req.user!;
  const b = db.prepare('SELECT * FROM battles WHERE id = ?').get(id) as any;
  if (!b) throw new HttpError(404, 'Battle not found');
  if (b.host_id !== me.id && b.opponent_id !== me.id) throw new HttpError(403, 'Not your battle');
  if (b.status === 'invited' || b.status === 'live') throw new HttpError(400, 'Finish the current battle first');
  const other = b.host_id === me.id ? b.opponent_id : b.host_id;
  if (isBlockedBetween(me.id, other)) throw new HttpError(400, 'You cannot battle this user');
  const open = db
    .prepare("SELECT id FROM battles WHERE status IN ('invited','live') AND (host_id IN (?,?) OR opponent_id IN (?,?))")
    .get(me.id, other, me.id, other);
  if (open) throw new HttpError(400, 'You or your opponent are already in an active battle');
  const streamId = parseId(req.body?.stream_id || b.stream_id);
  const stream = getStream(streamId);
  if (stream.host_id !== me.id) throw new HttpError(400, 'The rematch must be hosted from your own LIVE stream');
  if (stream.status !== 'live') throw new HttpError(400, 'Go LIVE before starting a rematch');
  const ts = now();
  const info = db
    .prepare("INSERT INTO battles (host_id, opponent_id, stream_id, status, duration_sec, created_at) VALUES (?,?,?,'invited',?,?)")
    .run(me.id, other, streamId, b.duration_sec, ts);
  const nid = Number(info.lastInsertRowid);
  const fresh = db.prepare('SELECT * FROM battles WHERE id = ?').get(nid);
  notify(other, 'battle', me.id, nid, `requested a LIVE Battle rematch on "${stream.title}"`);
  pushUser(other, { type: 'battle:invited', battle: battleView(fresh, other) });
  pushChannel(`live:${streamId}`, { type: 'battle:invited', battle: battleView(fresh, me.id) });
  res.json({ battle: battleView(fresh, me.id) });
}));

/* ------------------------------------------------------------------ */
/*                               CALLS                                */
/* ------------------------------------------------------------------ */

function iceServers(): { iceServers: RTCIceServerConfig[]; turnConfigured: boolean } {
  const iceServers: RTCIceServerConfig[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const turnUrl = process.env.TURN_URL;
  if (turnUrl) {
    const urls = turnUrl.split(',').map((s) => s.trim()).filter(Boolean);
    const entry: RTCIceServerConfig = { urls };
    if (process.env.TURN_USERNAME) entry.username = process.env.TURN_USERNAME;
    if (process.env.TURN_CREDENTIAL) entry.credential = process.env.TURN_CREDENTIAL;
    iceServers.push(entry);
  }
  return { iceServers, turnConfigured: !!turnUrl };
}

type RTCIceServerConfig = { urls: string | string[]; username?: string; credential?: string };

function canCallUser(from: number, to: number): { ok: boolean; reason?: string } {
  if (from === to) return { ok: false, reason: 'You cannot call yourself' };
  if (isBlockedBetween(from, to)) return { ok: false, reason: 'You cannot call this user.' };
  const s = db.prepare('SELECT who_can_call FROM user_settings WHERE user_id = ?').get(to) as any;
  const setting = s?.who_can_call || 'everyone';
  if (setting === 'nobody') return { ok: false, reason: 'This user does not accept calls.' };
  const friends = !!db
    .prepare("SELECT 1 FROM friendships WHERE status = 'accepted' AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))")
    .get(from, to, to, from);
  if (setting === 'friends' && !friends) return { ok: false, reason: 'Only friends can call this user.' };
  if (setting === 'followers' && !friends && !db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(from, to)) {
    return { ok: false, reason: 'This user only accepts calls from followers.' };
  }
  return { ok: true };
}

function callView(c: any, viewerId?: number) {
  if (!c) return null;
  const participants = (db.prepare('SELECT * FROM call_participants WHERE call_id = ? ORDER BY joined_at IS NULL, joined_at ASC').all(c.id) as any[]).map(
    (p) => ({
      user_id: p.user_id,
      user: mini(p.user_id),
      status: p.status,
      joined_at: p.joined_at || null,
      left_at: p.left_at || null,
    }),
  );
  const mine = viewerId ? participants.find((p) => p.user_id === viewerId) : null;
  const incoming = !!viewerId && c.caller_id !== viewerId;
  const missedForMe = !!incoming && (c.status === 'missed' || (mine && mine.status === 'missed'));
  return {
    id: c.id,
    type: c.type,
    is_group: !!c.is_group,
    status: c.status,
    conversation_id: c.conversation_id,
    caller_id: c.caller_id,
    callee_id: c.callee_id,
    caller: mini(c.caller_id),
    callee: c.callee_id ? mini(c.callee_id) : null,
    participants,
    started_at: c.started_at,
    accepted_at: c.accepted_at,
    ended_at: c.ended_at,
    duration_sec: c.duration_sec,
    direction: incoming ? 'incoming' : 'outgoing',
    my_status: mine?.status || null,
    is_missed_for_me: missedForMe,
    participants_count: participants.length,
  };
}

function getCall(id: number) {
  const c = db.prepare('SELECT * FROM calls WHERE id = ?').get(id) as any;
  if (!c) throw new HttpError(404, 'Call not found');
  return c;
}

function isCallParticipant(callId: number, userId: number) {
  return !!db.prepare('SELECT 1 FROM call_participants WHERE call_id = ? AND user_id = ?').get(callId, userId);
}

function pushCallUpdate(callId: number, eventType = 'call:updated') {
  const c = getCall(callId);
  const participants = db.prepare('SELECT user_id FROM call_participants WHERE call_id = ?').all(callId) as any[];
  for (const p of participants) pushUser(p.user_id, { type: eventType, call: callView(c, p.user_id) });
  pushChannel(`call:${callId}`, { type: eventType, call: callView(c) });
}

/** Expires ringing calls that were never answered and records missed-call notifications. */
export function sweepCalls() {
  const cutoff = now() - RING_TIMEOUT_MS;
  const stale = db.prepare("SELECT * FROM calls WHERE status = 'ringing' AND started_at <= ?").all(cutoff) as any[];
  for (const c of stale) {
    const ts = c.started_at + RING_TIMEOUT_MS;
    db.prepare("UPDATE calls SET status = 'missed', ended_at = ? WHERE id = ? AND status = 'ringing'").run(ts, c.id);
    const invited = db.prepare("SELECT user_id FROM call_participants WHERE call_id = ? AND user_id != ?").all(c.id, c.caller_id) as any[];
    for (const p of invited) {
      db.prepare("UPDATE call_participants SET status = 'missed', left_at = ? WHERE call_id = ? AND user_id = ? AND status = 'invited'").run(ts, c.id, p.user_id);
      const s = db.prepare('SELECT notify_calls FROM user_settings WHERE user_id = ?').get(p.user_id) as any;
      if (!s || s.notify_calls !== 0) notify(p.user_id, 'call', c.caller_id, c.id, `missed your ${c.type === 'video' ? 'video' : 'audio'} call`);
    }
    db.prepare("UPDATE call_participants SET status = 'left', left_at = ? WHERE call_id = ? AND user_id = ? AND status != 'missed'").run(ts, c.id, c.caller_id);
    pushCallUpdate(c.id, 'call:ended');
  }
}

router.get('/calls/ice', requireAuth, asyncHandler(async (_req, res) => {
  res.json(iceServers());
}));

router.get('/calls/active', requireAuth, asyncHandler(async (req, res) => {
  sweepCalls();
  const me = req.user!.id;
  const row = db
    .prepare(
      `SELECT c.* FROM calls c
       JOIN call_participants p ON p.call_id = c.id AND p.user_id = ?
       WHERE c.status IN ('ringing','accepted') AND p.status IN ('invited','accepted')
         AND c.started_at > ?
       ORDER BY c.started_at DESC LIMIT 1`,
    )
    .get(me, now() - 6 * 3600 * 1000) as any;
  res.json({ call: row ? callView(row, me) : null });
}));

router.get('/calls/history', requireAuth, asyncHandler(async (req, res) => {
  sweepCalls();
  const me = req.user!.id;
  const rows = db
    .prepare(
      `SELECT c.* FROM calls c WHERE c.id IN (SELECT call_id FROM call_participants WHERE user_id = ?)
       ORDER BY c.started_at DESC LIMIT 60`,
    )
    .all(me) as any[];
  res.json({ calls: rows.map((c) => callView(c, me)) });
}));

router.post('/calls/start', requireAuth, rateLimit('call-start', 30, 60000), asyncHandler(async (req, res) => {
  const me = req.user!;
  if (me.status !== 'active') throw new HttpError(403, 'Your account cannot start calls');
  const body = req.body || {};
  const type = body.type === 'video' ? 'video' : 'audio';
  const ts = now();

  const busy = db
    .prepare("SELECT id FROM calls WHERE status IN ('ringing','accepted') AND started_at > ? AND id IN (SELECT call_id FROM call_participants WHERE user_id = ? AND status IN ('invited','accepted'))")
    .get(ts - 6 * 3600 * 1000, me.id);
  if (busy) throw new HttpError(400, 'You are already in a call');

  let targets: number[] = [];
  let conversationId: number | null = null;
  if (body.conversation_id) {
    conversationId = parseId(body.conversation_id);
    const mem = db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(conversationId, me.id);
    if (!mem) throw new HttpError(403, 'You are not a member of this conversation');
    targets = (db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ?').all(conversationId, me.id) as any[]).map(
      (m) => m.user_id,
    );
  } else if (Array.isArray(body.user_ids)) {
    const rawIds: number[] = body.user_ids.map((v: any) => parseId(v));
    targets = Array.from(new Set<number>(rawIds.filter((v) => v !== me.id)));
  } else if (body.callee_id) {
    targets = [parseId(body.callee_id)];
  }
  if (!targets.length) throw new HttpError(400, 'No call recipient selected');
  if (targets.length > MAX_CALL_PARTICIPANTS - 1) throw new HttpError(400, `A call supports up to ${MAX_CALL_PARTICIPANTS} participants`);

  const allowed: number[] = [];
  let firstReason = '';
  for (const t of targets) {
    const check = canCallUser(me.id, t);
    if (check.ok) allowed.push(t);
    else firstReason ||= check.reason || 'This user cannot be called';
  }
  if (!allowed.length) throw new HttpError(403, firstReason || 'You cannot call this user');

  const isGroup = allowed.length > 1 || !!conversationId;
  const calleeId = !isGroup ? allowed[0] : null;
  const info = db
    .prepare(
      `INSERT INTO calls (caller_id, callee_id, conversation_id, type, is_group, status, started_at)
       VALUES (?,?,?,?,?, 'ringing', ?)`,
    )
    .run(me.id, calleeId, conversationId, type, isGroup ? 1 : 0, ts);
  const callId = Number(info.lastInsertRowid);
  const insPart = db.prepare('INSERT INTO call_participants (call_id, user_id, status, joined_at) VALUES (?,?,?,?)');
  insPart.run(callId, me.id, 'accepted', ts);
  for (const uid of allowed) insPart.run(callId, uid, 'invited', null);

  const call = getCall(callId);
  pushUser(me.id, { type: 'call:created', call: callView(call, me.id) });
  for (const uid of allowed) {
    pushUser(uid, { type: 'call:incoming', call: callView(call, uid) });
    const s = db.prepare('SELECT notify_calls FROM user_settings WHERE user_id = ?').get(uid) as any;
    if (!s || s.notify_calls !== 0) {
      notify(uid, 'call', me.id, callId, `is calling you (${type === 'video' ? 'video' : 'audio'})`);
    }
  }
  res.json({ call: callView(call, me.id) });
}));

router.get('/calls/:id', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const c = getCall(id);
  if (!isCallParticipant(id, req.user!.id) && c.caller_id !== req.user!.id && c.callee_id !== req.user!.id) {
    throw new HttpError(403, 'Not your call');
  }
  res.json({ call: callView(c, req.user!.id) });
}));

router.post('/calls/:id/accept', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const me = req.user!.id;
  const c = getCall(id);
  const p = db.prepare('SELECT * FROM call_participants WHERE call_id = ? AND user_id = ?').get(id, me) as any;
  if (!p) throw new HttpError(403, 'Not your call');
  if (p.status === 'accepted' && c.status === 'accepted') return res.json({ call: callView(c, me) });
  if (c.status !== 'ringing' || p.status !== 'invited') throw new HttpError(400, 'This call is no longer available');
  const ts = now();
  db.prepare("UPDATE call_participants SET status = 'accepted', joined_at = ? WHERE call_id = ? AND user_id = ?").run(ts, id, me);
  db.prepare("UPDATE calls SET status = 'accepted', accepted_at = COALESCE(accepted_at, ?) WHERE id = ? AND status = 'ringing'").run(ts, id);
  const fresh = getCall(id);
  pushCallUpdate(id, 'call:accepted');
  res.json({ call: callView(fresh, me) });
}));

router.post('/calls/:id/decline', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const me = req.user!.id;
  const c = getCall(id);
  if (c.status !== 'ringing') throw new HttpError(400, 'This call is no longer ringing');
  const p = db.prepare('SELECT * FROM call_participants WHERE call_id = ? AND user_id = ?').get(id, me) as any;
  if (!p || p.status !== 'invited') throw new HttpError(400, 'You cannot decline this call');
  const ts = now();
  db.prepare("UPDATE call_participants SET status = 'declined', left_at = ? WHERE call_id = ? AND user_id = ?").run(ts, id, me);
  const remaining = (db.prepare("SELECT COUNT(*) c FROM call_participants WHERE call_id = ? AND status = 'invited'").get(id) as any).c;
  if (remaining === 0) {
    db.prepare("UPDATE calls SET status = 'declined', ended_at = ? WHERE id = ?").run(ts, id);
    db.prepare("UPDATE call_participants SET status = 'left', left_at = ? WHERE call_id = ? AND status = 'accepted'").run(ts, id);
  }
  notify(c.caller_id, 'call', me, id, c.is_group ? 'declined your group call' : `declined your ${c.type === 'video' ? 'video' : 'audio'} call`);
  pushCallUpdate(id, remaining === 0 ? 'call:ended' : 'call:updated');
  res.json({ call: callView(getCall(id), me) });
}));

router.post('/calls/:id/end', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const me = req.user!.id;
  const c = getCall(id);
  const p = db.prepare('SELECT * FROM call_participants WHERE call_id = ? AND user_id = ?').get(id, me) as any;
  if (!p && c.caller_id !== me && c.callee_id !== me) throw new HttpError(403, 'Not your call');
  if (c.status === 'ended' || c.status === 'declined' || c.status === 'missed') return res.json({ call: callView(c, me) });
  const ts = now();
  const acceptedAt = c.accepted_at || 0;
  const duration = acceptedAt ? Math.max(0, Math.round((ts - acceptedAt) / 1000)) : 0;
  const missed = db.prepare("SELECT user_id FROM call_participants WHERE call_id = ? AND status = 'invited' AND user_id != ?").all(id, me) as any[];
  db.prepare("UPDATE calls SET status = ?, ended_at = ?, duration_sec = ? WHERE id = ?").run(acceptedAt ? 'ended' : 'missed', ts, duration, id);
  db.prepare("UPDATE call_participants SET status = 'left', left_at = ? WHERE call_id = ? AND status = 'accepted'").run(ts, id);
  db.prepare("UPDATE call_participants SET status = 'missed', left_at = ? WHERE call_id = ? AND status = 'invited'").run(ts, id);
  for (const m of missed) {
    const s = db.prepare('SELECT notify_calls FROM user_settings WHERE user_id = ?').get(m.user_id) as any;
    if (!s || s.notify_calls !== 0) {
      notify(m.user_id, 'call', c.caller_id, id, `missed your ${c.type === 'video' ? 'video' : 'audio'} call`);
    }
  }
  pushCallUpdate(id, 'call:ended');
  res.json({ call: callView(getCall(id), me) });
}));

router.post('/calls/:id/invite', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const me = req.user!.id;
  const c = getCall(id);
  if (c.status !== 'ringing' && c.status !== 'accepted') throw new HttpError(400, 'This call has ended');
  const p = db.prepare("SELECT * FROM call_participants WHERE call_id = ? AND user_id = ? AND status = 'accepted'").get(id, me) as any;
  if (!p) throw new HttpError(403, 'Join the call before inviting others');
  const ids: number[] = Array.isArray(req.body?.user_ids) ? req.body.user_ids.map((v: any) => parseId(v)) : [];
  const count = (db.prepare('SELECT COUNT(*) c FROM call_participants WHERE call_id = ?').get(id) as any).c;
  if (count + ids.length > MAX_CALL_PARTICIPANTS) throw new HttpError(400, `A call supports up to ${MAX_CALL_PARTICIPANTS} participants`);
  for (const uid of ids) {
    if (uid === me || isCallParticipant(id, uid)) continue;
    const check = canCallUser(me, uid);
    if (!check.ok) throw new HttpError(403, check.reason || 'This user cannot be called');
    db.prepare("INSERT INTO call_participants (call_id, user_id, status) VALUES (?,?,'invited')").run(id, uid);
    db.prepare('UPDATE calls SET is_group = 1 WHERE id = ?').run(id);
    pushUser(uid, { type: 'call:incoming', call: callView(getCall(id), uid) });
    notify(uid, 'call', me, id, `invited you to a group ${c.type === 'video' ? 'video' : 'audio'} call`);
  }
  pushCallUpdate(id, 'call:updated');
  res.json({ call: callView(getCall(id), me) });
}));

router.post('/calls/:id/participants/:userId/remove', requireAuth, asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const uid = parseId(req.params.userId);
  const me = req.user!.id;
  const c = getCall(id);
  if (c.caller_id !== me) throw new HttpError(403, 'Only the call initiator can remove participants');
  if (uid === c.caller_id) throw new HttpError(400, 'The initiator cannot be removed');
  const p = db.prepare('SELECT * FROM call_participants WHERE call_id = ? AND user_id = ?').get(id, uid) as any;
  if (!p) throw new HttpError(404, 'Participant not found');
  db.prepare("UPDATE call_participants SET status = 'removed', left_at = ? WHERE call_id = ? AND user_id = ?").run(now(), id, uid);
  pushUser(uid, { type: 'call:removed', call_id: id });
  pushCallUpdate(id, 'call:updated');
  res.json({ call: callView(getCall(id), me) });
}));

export default router;
