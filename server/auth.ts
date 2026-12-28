import type { Request, Response, NextFunction } from 'express';
import { db } from './db';
import { HttpError, randomToken } from './util';

export const SESSION_COOKIE = 'roma_session';

export type AuthUser = {
  id: number;
  first_name: string;
  last_name: string;
  username: string;
  email: string;
  avatar: string | null;
  cover: string | null;
  bio: string;
  location: string;
  role: string;
  status: string;
  is_private: number;
  coin_balance: number;
  email_verified: number;
  is_verified: number;
};

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionToken?: string;
    }
  }
}

export function createSession(res: Response, userId: number, remember: boolean, ua?: string, ip?: string): string {
  const token = randomToken(32);
  const ttl = remember ? 30 * 24 * 3600 * 1000 : 7 * 24 * 3600 * 1000;
  const expires = Date.now() + ttl;
  db.prepare('INSERT INTO sessions (token, user_id, remember, expires_at, created_at, ua, ip) VALUES (?,?,?,?,?,?,?)').run(
    token,
    userId,
    remember ? 1 : 0,
    expires,
    Date.now(),
    (ua || '').slice(0, 200),
    (ip || '').slice(0, 80),
  );
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === '1',
    maxAge: ttl,
    path: '/',
  });
  return token;
}

export function publicUser(row: any, viewerId?: number) {
  if (!row) return null;
  const followerCount = (db.prepare('SELECT COUNT(*) c FROM follows WHERE following_id = ?').get(row.id) as any).c;
  const followingCount = (db.prepare('SELECT COUNT(*) c FROM follows WHERE follower_id = ?').get(row.id) as any).c;
  const friendCount = (
    db.prepare(
      "SELECT COUNT(*) c FROM friendships WHERE status = 'accepted' AND (requester_id = ? OR addressee_id = ?)",
    ).get(row.id, row.id) as any
  ).c;
  const cp = db.prepare('SELECT points FROM creator_points WHERE user_id = ?').get(row.id) as any;
  const gp = db.prepare('SELECT coins_spent FROM gifter_points WHERE user_id = ?').get(row.id) as any;
  const cLevel = creatorLevelFor(cp?.points || 0);
  const gLevel = gifterLevelFor(gp?.coins_spent || 0);
  const badges = db
    .prepare(
      `SELECT b.code, b.name, b.icon, b.color, b.description, ub.awarded_at FROM user_badges ub
       JOIN badges b ON b.code = ub.badge_code WHERE ub.user_id = ? ORDER BY ub.awarded_at DESC`,
    )
    .all(row.id);
  const playButtons = db.prepare('SELECT button_code FROM user_play_buttons WHERE user_id = ?').all(row.id) as any[];
  const following = viewerId
    ? !!(db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, row.id))
    : false;
  let friendship = 'none';
  if (viewerId && viewerId !== row.id) {
    const f = db
      .prepare(
        `SELECT status, requester_id FROM friendships
         WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)`,
      )
      .get(viewerId, row.id, row.id, viewerId) as any;
    if (f) friendship = f.status === 'accepted' ? 'friends' : f.requester_id === viewerId ? 'requested' : 'incoming';
  }
  return {
    id: row.id,
    first_name: row.first_name,
    last_name: row.last_name,
    username: row.username,
    email: viewerId === row.id ? row.email : undefined,
    avatar: row.avatar,
    cover: row.cover,
    bio: row.bio,
    location: row.location,
    is_private: !!row.is_private,
    role: row.role,
    status: row.status,
    is_verified: !!row.is_verified,
    email_verified: !!row.email_verified,
    coin_balance: viewerId === row.id ? row.coin_balance : undefined,
    followers: followerCount,
    following_count: followingCount,
    friends: friendCount,
    creator_points: cp?.points || 0,
    creator_level: cLevel.level,
    creator_rank: cLevel.rank_name,
    creator_color: cLevel.color,
    gifter_points: gp?.coins_spent || 0,
    gifter_level: gLevel.level,
    gifter_rank: gLevel.rank_name,
    gifter_color: gLevel.color,
    badges,
    play_buttons: playButtons.map((b) => b.button_code),
    is_following: following,
    friendship,
    created_at: row.created_at,
  };
}

export function creatorLevelFor(points: number) {
  const row =
    (db.prepare('SELECT * FROM creator_levels WHERE points_required <= ? ORDER BY points_required DESC LIMIT 1').get(points) as any) ||
    ({ level: 0, rank_name: 'New Creator', color: '#8899aa' } as any);
  return { level: row.level, rank_name: row.rank_name, color: row.color };
}

export function gifterLevelFor(coins: number) {
  const row =
    (db.prepare('SELECT * FROM gifter_levels WHERE coins_required <= ? ORDER BY coins_required DESC LIMIT 1').get(coins) as any) ||
    ({ level: 0, rank_name: 'New Gifter', color: '#8899aa' } as any);
  return { level: row.level, rank_name: row.rank_name, color: row.color };
}

/** Loads the session user if present (does not fail). */
export function attachUser(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) {
    const session = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token) as any;
    if (session && session.expires_at > Date.now()) {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(session.user_id) as any;
      if (user && user.status !== 'banned' && user.status !== 'deactivated') {
        req.user = user as AuthUser;
        req.sessionToken = token;
      }
    }
  }
  next();
}

export function requireAuth(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'You must be logged in', 'UNAUTHENTICATED'));
  if (req.user.status === 'suspended') return next(new HttpError(403, 'Your account is suspended', 'SUSPENDED'));
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  if (!req.user) return next(new HttpError(401, 'You must be logged in', 'UNAUTHENTICATED'));
  if (req.user.role !== 'admin') return next(new HttpError(403, 'Administrator access required', 'FORBIDDEN'));
  next();
}

export function audit(adminId: number, action: string, targetType?: string, targetId?: number, details: any = {}) {
  db.prepare('INSERT INTO admin_audit_logs (admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)').run(
    adminId,
    action,
    targetType || null,
    targetId ?? null,
    JSON.stringify(details),
    Date.now(),
  );
}

export function isBlockedBetween(a: number, b: number): boolean {
  if (a === b) return false;
  const row = db
    .prepare('SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)')
    .get(a, b, b, a);
  return !!row;
}
