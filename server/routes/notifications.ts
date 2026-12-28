import { Router } from 'express';
import { db } from '../db';
import { requireAuth } from '../auth';
import { HttpError, parseId, asyncHandler } from '../util';

const router = Router();
router.use(requireAuth);

function notifView(row: any) {
  const actor = row.actor_id
    ? (db.prepare('SELECT id, first_name, last_name, username, avatar FROM users WHERE id = ?').get(row.actor_id) as any) || null
    : null;
  return { ...row, is_read: !!row.is_read, actor };
}

function unreadCount(userId: number): number {
  return (db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND is_read = 0').get(userId) as any).c;
}

router.get('/notifications', asyncHandler(async (req, res) => {
  const me = req.user!.id;
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const filter = req.query.filter === 'unread' ? 'unread' : 'all';
  const rows = filter === 'unread'
    ? (db.prepare('SELECT * FROM notifications WHERE user_id = ? AND is_read = 0 ORDER BY id DESC LIMIT ?').all(me, limit) as any[])
    : (db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(me, limit) as any[]);
  res.json({ notifications: rows.map(notifView), unread: unreadCount(me) });
}));

router.post('/notifications/read-all', asyncHandler(async (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0').run(req.user!.id);
  res.json({ ok: true, unread: 0 });
}));

router.delete('/notifications', asyncHandler(async (req, res) => {
  db.prepare('DELETE FROM notifications WHERE user_id = ?').run(req.user!.id);
  res.json({ ok: true, unread: 0 });
}));

router.post('/notifications/:id/read', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const info = db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(id, req.user!.id);
  if (info.changes === 0) throw new HttpError(404, 'Notification not found');
  res.json({ ok: true, unread: unreadCount(req.user!.id) });
}));

router.delete('/notifications/:id', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const info = db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(id, req.user!.id);
  if (info.changes === 0) throw new HttpError(404, 'Notification not found');
  res.json({ ok: true, unread: unreadCount(req.user!.id) });
}));

export default router;
