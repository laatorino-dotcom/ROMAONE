import { Router } from 'express';
import { db, now } from '../db';
import { publicUser, requireAuth, isBlockedBetween } from '../auth';
import { HttpError, parseId, cleanText, jsonParse } from '../util';
import { notify } from '../economy';
import { pushChannel, pushUser, isOnline } from '../realtime';

const router = Router();

export function userMini(id: number) {
  return (
    (db.prepare('SELECT id, first_name, last_name, username, avatar FROM users WHERE id = ?').get(id) as any) || null
  );
}

function convMembers(convId: number) {
  return db
    .prepare(
      `SELECT cm.user_id, cm.role, cm.muted, cm.last_read_at, cm.joined_at,
        u.first_name, u.last_name, u.username, u.avatar
       FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?`,
    )
    .all(convId) as any[];
}

function msgView(m: any, me: number) {
  const sender = userMini(m.sender_id);
  const reactions = db
    .prepare('SELECT emoji, COUNT(*) AS count, MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS mine FROM message_reactions WHERE message_id = ? GROUP BY emoji')
    .all(me, m.id) as any[];
  const replyRow = m.reply_to
    ? (db.prepare('SELECT id, sender_id, content, type, media_url FROM messages WHERE id = ?').get(m.reply_to) as any)
    : null;
  const deletedForMe = !!db.prepare('SELECT 1 FROM message_deletions WHERE message_id = ? AND user_id = ?').get(m.id, me);
  return {
    id: m.id,
    conversation_id: m.conversation_id,
    sender_id: m.sender_id,
    sender,
    type: m.type,
    content: m.deleted_for_all ? '' : m.content,
    media_url: m.deleted_for_all ? null : m.media_url,
    reply_to: replyRow ? { id: replyRow.id, content: replyRow.deleted_for_all ? '' : replyRow.content, type: replyRow.type, sender: userMini(replyRow.sender_id) } : null,
    pinned: !!m.pinned,
    edited_at: m.edited_at || null,
    deleted_for_all: !!m.deleted_for_all,
    deleted_for_me: deletedForMe,
    reactions: reactions.map((r) => ({ emoji: r.emoji, count: r.count, mine: !!r.mine })),
    created_at: m.created_at,
    mine: m.sender_id === me,
  };
}

function convView(c: any, me: number) {
  const members = convMembers(c.id);
  const myMembership = members.find((m) => m.user_id === me) || { last_read_at: 0 };
  const others = members
    .filter((m) => m.user_id !== me)
    .map((m) => ({
      user_id: m.user_id,
      role: m.role,
      user: {
        id: m.user_id,
        first_name: m.first_name,
        last_name: m.last_name,
        username: m.username,
        avatar: m.avatar,
      },
      online: isOnline(m.user_id),
    }));
  const last = db
    .prepare(
      `SELECT m.*, u.username FROM messages m JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = ? AND m.deleted_for_all = 0
       AND NOT EXISTS (SELECT 1 FROM message_deletions d WHERE d.message_id = m.id AND d.user_id = ?)
       ORDER BY m.id DESC LIMIT 1`,
    )
    .get(c.id, me) as any;
  const unread = (
    db
      .prepare('SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ? AND id > ? AND sender_id != ? AND deleted_for_all = 0')
      .get(c.id, myMembership.last_read_at || 0, me) as any
  ).c;
  const other = others[0]?.user;
  return {
    id: c.id,
    is_group: !!c.is_group,
    name: c.is_group ? c.name || 'Group chat' : other ? `${other.first_name} ${other.last_name}` : 'Conversation',
    avatar: c.is_group ? c.avatar : other?.avatar || null,
    owner_id: c.owner_id,
    my_role: (myMembership as any).role || 'member',
    muted: !!myMembership.muted,
    members: others,
    member_ids: members.map((m) => m.user_id),
    online: c.is_group ? others.some((o) => o.online) : !!others[0]?.online,
    last_message: last ? msgView(last, me) : null,
    unread,
    updated_at: last?.created_at || c.created_at,
  };
}

function getMembership(convId: number, userId: number) {
  return db.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(convId, userId) as any;
}

function settingsOf(userId: number) {
  let s = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId) as any;
  if (!s) {
    db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(userId);
    s = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId) as any;
  }
  return s;
}

function areFriends(a: number, b: number) {
  return !!db
    .prepare(
      `SELECT 1 FROM friendships WHERE status = 'accepted' AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))`,
    )
    .get(a, b, b, a);
}

export function canMessageUser(from: number, to: number): { ok: boolean; reason?: string } {
  if (from === to) return { ok: true };
  if (isBlockedBetween(from, to)) return { ok: false, reason: 'You cannot message this user.' };
  const s = settingsOf(to);
  if (s.who_can_message === 'nobody') return { ok: false, reason: 'This user does not accept messages.' };
  if (s.who_can_message === 'friends' && !areFriends(from, to)) return { ok: false, reason: 'Only friends can message this user.' };
  if (s.who_can_message === 'followers') {
    const follows = !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(from, to);
    if (!follows && !areFriends(from, to)) return { ok: false, reason: 'This user only accepts messages from followers.' };
  }
  return { ok: true };
}

export function ensureDirectConversation(a: number, b: number): number {
  const existing = db
    .prepare(
      `SELECT c.id FROM conversations c
       JOIN conversation_members m1 ON m1.conversation_id = c.id AND m1.user_id = ?
       JOIN conversation_members m2 ON m2.conversation_id = c.id AND m2.user_id = ?
       WHERE c.is_group = 0 AND (SELECT COUNT(*) FROM conversation_members m3 WHERE m3.conversation_id = c.id) = 2
       LIMIT 1`,
    )
    .get(a, b) as any;
  if (existing) return existing.id;
  const ts = now();
  const info = db.prepare('INSERT INTO conversations (is_group, owner_id, created_at) VALUES (0, ?, ?)').run(a, ts);
  const id = Number(info.lastInsertRowid);
  db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, last_read_at, joined_at) VALUES (?,?,?,?,?)').run(id, a, 'member', ts, ts);
  db.prepare('INSERT INTO conversation_members (conversation_id, user_id, role, last_read_at, joined_at) VALUES (?,?,?,?,?)').run(id, b, 'member', ts, ts);
  return id;
}

router.get('/conversations', requireAuth, (req, res) => {
  const me = req.user!.id;
  const rows = db
    .prepare(
      `SELECT c.* FROM conversations c JOIN conversation_members cm ON cm.conversation_id = c.id AND cm.user_id = ?
       ORDER BY (SELECT COALESCE(MAX(m.created_at), c.created_at) FROM messages m WHERE m.conversation_id = c.id) DESC`,
    )
    .all(me) as any[];
  res.json(rows.map((c) => convView(c, me)));
});

router.post('/conversations', requireAuth, (req, res) => {
  const me = req.user!.id;
  const otherId = parseId(req.body?.user_id);
  if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(otherId)) throw new HttpError(404, 'User not found');
  const check = canMessageUser(me, otherId);
  if (!check.ok) throw new HttpError(403, check.reason!);
  const id = ensureDirectConversation(me, otherId);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as any;
  res.json(convView(conv, me));
});

router.post('/conversations/group', requireAuth, (req, res) => {
  const me = req.user!.id;
  const name = cleanText(String(req.body?.name || ''), 60);
  if (!name) throw new HttpError(400, 'Group name is required');
  const ids: number[] = Array.isArray(req.body?.member_ids)
    ? req.body.member_ids.map((x: any) => parseInt(x, 10)).filter((x: number) => Number.isFinite(x) && x !== me)
    : [];
  const valid = new Set<number>();
  for (const id of ids) {
    if (db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) valid.add(id);
  }
  if (valid.size < 1) throw new HttpError(400, 'Add at least one member');
  const ts = now();
  const info = db.prepare("INSERT INTO conversations (is_group, owner_id, name, created_at) VALUES (1, ?, ?, ?)").run(me, name, ts);
  const convId = Number(info.lastInsertRowid);
  db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, last_read_at, joined_at) VALUES (?,?,?,?,?)").run(convId, me, 'owner', ts, ts);
  for (const id of valid) {
    db.prepare("INSERT OR IGNORE INTO conversation_members (conversation_id, user_id, role, last_read_at, joined_at) VALUES (?,?,?,?,?)").run(convId, id, 'member', ts, ts);
    notify(id, 'group', me, convId, `added you to group ${name}`);
    pushUser(id, { type: 'conversation:new', conversation_id: convId });
  }
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  res.json(convView(conv, me));
});

router.get('/conversations/:id', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  if (!getMembership(convId, me)) throw new HttpError(403, 'Not a member of this conversation');
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  if (!conv) throw new HttpError(404, 'Conversation not found');
  res.json(convView(conv, me));
});

router.patch('/conversations/:id', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  const mem = getMembership(convId, me);
  if (!mem) throw new HttpError(403, 'Not a member of this conversation');
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  const b = req.body || {};
  if (typeof b.muted !== 'undefined') {
    db.prepare('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND user_id = ?').run(b.muted ? 1 : 0, convId, me);
  }
  if (conv.is_group) {
    if (conv.owner_id === me || mem.role === 'admin') {
      if (typeof b.name === 'string' && b.name.trim()) db.prepare('UPDATE conversations SET name = ? WHERE id = ?').run(cleanText(b.name, 60), convId);
      if (typeof b.avatar === 'string') db.prepare('UPDATE conversations SET avatar = ? WHERE id = ?').run(b.avatar || null, convId);
    }
  }
  res.json(convView(db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId), me));
});

router.get('/conversations/:id/messages', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  const mem = getMembership(convId, me);
  if (!mem) throw new HttpError(403, 'Not a member of this conversation');
  const q = cleanText(String(req.query.q || ''), 80);
  const before = parseInt(String(req.query.before || ''), 10);
  const limit = Math.min(60, Math.max(10, parseInt(String(req.query.limit || '40'), 10) || 40));
  let rows: any[];
  if (q) {
    rows = db
      .prepare(
        `SELECT * FROM messages WHERE conversation_id = ? AND deleted_for_all = 0 AND content LIKE ? ESCAPE '\\'
         AND NOT EXISTS (SELECT 1 FROM message_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(convId, `%${q.replace(/[%_]/g, '\\$&')}%`, me, 50);
  } else if (Number.isFinite(before)) {
    rows = db
      .prepare(
        `SELECT * FROM messages WHERE conversation_id = ? AND id < ?
         AND NOT EXISTS (SELECT 1 FROM message_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(convId, before, me, limit);
  } else {
    rows = db
      .prepare(
        `SELECT * FROM messages WHERE conversation_id = ?
         AND NOT EXISTS (SELECT 1 FROM message_deletions d WHERE d.message_id = messages.id AND d.user_id = ?)
         ORDER BY id DESC LIMIT ?`,
      )
      .all(convId, me, limit);
  }
  res.json({ messages: rows.reverse().map((m) => msgView(m, me)), pinned: (db.prepare('SELECT * FROM messages WHERE conversation_id = ? AND pinned = 1 AND deleted_for_all = 0 ORDER BY id DESC').all(convId) as any[]).map((m) => msgView(m, me)) });
});

router.post('/conversations/:id/messages', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  const mem = getMembership(convId, me);
  if (!mem) throw new HttpError(403, 'Not a member of this conversation');
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  if (!conv) throw new HttpError(404, 'Conversation not found');
  if (!conv.is_group) {
    const otherId = (db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id = ? AND user_id != ? LIMIT 1').get(convId, me) as any)?.user_id;
    if (otherId) {
      const check = canMessageUser(me, otherId);
      if (!check.ok) throw new HttpError(403, check.reason!);
    }
  }
  const b = req.body || {};
  const allowedTypes = ['text', 'image', 'video', 'document', 'voice'];
  const type = allowedTypes.includes(b.type) ? b.type : 'text';
  const content = cleanText(String(b.content || ''), 4000);
  const mediaUrl = typeof b.media_url === 'string' && b.media_url.length < 500 ? b.media_url : null;
  if (!content && !mediaUrl) throw new HttpError(400, 'Message cannot be empty');
  const sender = db.prepare('SELECT status FROM users WHERE id = ?').get(me) as any;
  if (sender.status === 'suspended') throw new HttpError(403, 'Your account is suspended');
  let replyTo: number | null = null;
  if (b.reply_to) {
    const parent = db.prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ?').get(parseId(b.reply_to), convId) as any;
    if (parent) replyTo = parent.id;
  }
  const ts = now();
  const info = db
    .prepare('INSERT INTO messages (conversation_id, sender_id, type, content, media_url, reply_to, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(convId, me, type, content, mediaUrl, replyTo, ts);
  const id = Number(info.lastInsertRowid);
  db.prepare('UPDATE conversation_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(ts, convId, me);
  const msg = msgView(db.prepare('SELECT * FROM messages WHERE id = ?').get(id), me);
  const event = { type: 'message:new', conversation_id: convId, message: msg };
  pushChannel(`conv:${convId}`, event);
  for (const m of convMembers(convId)) {
    if (m.user_id === me) continue;
    pushUser(m.user_id, event);
    const s = settingsOf(m.user_id);
    if (s.notify_messages && !m.muted) {
      const preview = type === 'text' ? content.slice(0, 80) : `[${type}]`;
      notify(m.user_id, 'message', me, convId, preview);
    }
  }
  res.json(msg);
});

router.post('/conversations/:id/read', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  if (!getMembership(convId, me)) throw new HttpError(403, 'Not a member of this conversation');
  db.prepare('UPDATE conversation_members SET last_read_at = ? WHERE conversation_id = ? AND user_id = ?').run(now(), convId, me);
  pushChannel(`conv:${convId}`, { type: 'message:seen', conversation_id: convId, user_id: me, at: now() });
  res.json({ ok: true });
});

router.post('/messages/:id/react', requireAuth, (req, res) => {
  const me = req.user!.id;
  const msgId = parseId(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId) as any;
  if (!msg) throw new HttpError(404, 'Message not found');
  if (!getMembership(msg.conversation_id, me)) throw new HttpError(403, 'Not a member');
  const emoji = String(req.body?.emoji || '❤️').slice(0, 8);
  const existing = db.prepare('SELECT emoji FROM message_reactions WHERE message_id = ? AND user_id = ?').get(msgId, me) as any;
  if (existing && existing.emoji === emoji) {
    db.prepare('DELETE FROM message_reactions WHERE message_id = ? AND user_id = ?').run(msgId, me);
  } else {
    db.prepare('INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?) ON CONFLICT(message_id, user_id) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at').run(msgId, me, emoji, now());
  }
  const updated = msgView(msg, me);
  pushChannel(`conv:${msg.conversation_id}`, { type: 'message:update', conversation_id: msg.conversation_id, message: updated });
  res.json(updated);
});

router.patch('/messages/:id', requireAuth, (req, res) => {
  const me = req.user!.id;
  const msgId = parseId(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId) as any;
  if (!msg) throw new HttpError(404, 'Message not found');
  if (msg.sender_id !== me) throw new HttpError(403, 'You can only edit your own messages');
  if (msg.deleted_for_all) throw new HttpError(400, 'Message was unsent');
  if (msg.type !== 'text') throw new HttpError(400, 'Only text messages can be edited');
  if (now() - msg.created_at > 15 * 60 * 1000) throw new HttpError(400, 'Messages can only be edited within 15 minutes');
  const content = cleanText(String(req.body?.content || ''), 4000);
  if (!content) throw new HttpError(400, 'Message cannot be empty');
  db.prepare('UPDATE messages SET content = ?, edited_at = ? WHERE id = ?').run(content, now(), msgId);
  const updated = msgView(db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId), me);
  pushChannel(`conv:${msg.conversation_id}`, { type: 'message:update', conversation_id: msg.conversation_id, message: updated });
  res.json(updated);
});

router.delete('/messages/:id', requireAuth, (req, res) => {
  const me = req.user!.id;
  const msgId = parseId(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId) as any;
  if (!msg) throw new HttpError(404, 'Message not found');
  if (!getMembership(msg.conversation_id, me)) throw new HttpError(403, 'Not a member');
  const mode = String(req.query.mode || (req.body?.mode as string) || 'me');
  if (mode === 'all') {
    if (msg.sender_id !== me) throw new HttpError(403, 'You can only unsend your own messages');
    db.prepare('UPDATE messages SET deleted_for_all = 1, deleted_for_all_at = ? WHERE id = ?').run(now(), msgId);
    pushChannel(`conv:${msg.conversation_id}`, { type: 'message:delete', conversation_id: msg.conversation_id, message_id: msgId, mode: 'all' });
  } else {
    db.prepare('INSERT OR IGNORE INTO message_deletions (message_id, user_id) VALUES (?,?)').run(msgId, me);
    pushUser(me, { type: 'message:delete', conversation_id: msg.conversation_id, message_id: msgId, mode: 'me' });
  }
  res.json({ ok: true, mode });
});

router.post('/messages/:id/pin', requireAuth, (req, res) => {
  const me = req.user!.id;
  const msgId = parseId(req.params.id);
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId) as any;
  if (!msg) throw new HttpError(404, 'Message not found');
  if (!getMembership(msg.conversation_id, me)) throw new HttpError(403, 'Not a member');
  const next = msg.pinned ? 0 : 1;
  db.prepare('UPDATE messages SET pinned = ? WHERE id = ?').run(next, msgId);
  pushChannel(`conv:${msg.conversation_id}`, { type: 'message:update', conversation_id: msg.conversation_id, message: msgView({ ...msg, pinned: next }, me) });
  res.json({ ok: true, pinned: !!next });
});

router.post('/conversations/:id/members', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  if (!conv) throw new HttpError(404, 'Conversation not found');
  const mem = getMembership(convId, me);
  if (!mem || (!conv.is_group && mem.role !== 'owner')) throw new HttpError(403, 'Not allowed');
  if (conv.is_group && conv.owner_id !== me && mem.role !== 'admin') throw new HttpError(403, 'Only admins can add members');
  const raw = Array.isArray(req.body?.user_ids) ? req.body.user_ids : [req.body?.user_id];
  const ts = now();
  const added: number[] = [];
  for (const r of raw) {
    const uid = parseInt(String(r), 10);
    if (!Number.isFinite(uid) || !db.prepare("SELECT 1 FROM users WHERE id = ? AND status = 'active'").get(uid)) continue;
    if (getMembership(convId, uid)) continue;
    db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, last_read_at, joined_at) VALUES (?,?,?,?,?)").run(convId, uid, 'member', ts, ts);
    added.push(uid);
    pushUser(uid, { type: 'conversation:new', conversation_id: convId });
    if (conv.is_group) notify(uid, 'group', me, convId, `added you to group ${conv.name || 'chat'}`);
  }
  if (!added.length) throw new HttpError(400, 'No new members added');
  res.json({ added });
});

router.delete('/conversations/:id/members/:userId', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  const targetId = parseId(req.params.userId);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  const mem = getMembership(convId, me);
  if (!conv || !mem) throw new HttpError(404, 'Conversation not found');
  const isAdmin = conv.owner_id === me || mem.role === 'admin';
  if (!isAdmin && targetId !== me) throw new HttpError(403, 'Only admins can remove members');
  db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND user_id = ?').run(convId, targetId);
  pushUser(targetId, { type: 'conversation:removed', conversation_id: convId });
  pushChannel(`conv:${convId}`, { type: 'conversation:update', conversation_id: convId });
  res.json({ ok: true });
});

router.patch('/conversations/:id/members/:userId', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  const targetId = parseId(req.params.userId);
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(convId) as any;
  if (!conv || conv.owner_id !== me) throw new HttpError(403, 'Only the group owner can change roles');
  const role = req.body?.role === 'admin' ? 'admin' : 'member';
  db.prepare('UPDATE conversation_members SET role = ? WHERE conversation_id = ? AND user_id = ? AND user_id != ?').run(role, convId, targetId, me);
  pushChannel(`conv:${convId}`, { type: 'conversation:update', conversation_id: convId });
  res.json({ ok: true, role });
});

router.post('/conversations/:id/typing', requireAuth, (req, res) => {
  const me = req.user!.id;
  const convId = parseId(req.params.id);
  if (!getMembership(convId, me)) throw new HttpError(403, 'Not a member');
  pushChannel(`conv:${convId}`, { type: 'typing', channel: `conv:${convId}`, userId: me, conversation_id: convId }, me);
  res.json({ ok: true });
});

router.get('/blocked-conversations-check', requireAuth, (req, res) => {
  res.json({ ok: true });
});

export default router;
