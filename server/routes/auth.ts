import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { db, now, getSetting } from '../db';
import { createSession, publicUser, requireAuth, SESSION_COOKIE } from '../auth';
import { asyncHandler, HttpError, randomCode, randomToken } from '../util';
import { sendEmail, emailProviderConfigured } from '../mailer';
import { creditCoins, notify } from '../economy';

const router = Router();

const usernameRe = /^[a-zA-Z0-9_.]{3,24}$/;

const registerSchema = z.object({
  first_name: z.string().trim().min(1, 'First name is required').max(60),
  last_name: z.string().trim().min(1, 'Last name is required').max(60),
  username: z.string().trim().regex(usernameRe, 'Username must be 3-24 characters (letters, numbers, _ .)'),
  email: z.string().trim().email('Valid email is required').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
  confirm_password: z.string(),
  dob: z.string().max(20).optional().default(''),
  avatar: z.string().max(500).optional().nullable(),
  accept_terms: z.literal(true, { message: 'You must accept the Terms of Service' }),
});

router.post('/register', async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new HttpError(400, issue?.message || 'Invalid registration data', 'VALIDATION');
  }
  const d = parsed.data;
  if (d.password !== d.confirm_password) throw new HttpError(400, 'Passwords do not match', 'PASSWORD_MISMATCH');

  const dupU = db.prepare('SELECT id FROM users WHERE username = ?').get(d.username);
  if (dupU) throw new HttpError(409, 'Username is already taken', 'USERNAME_TAKEN');
  const dupE = db.prepare('SELECT id FROM users WHERE email = ?').get(d.email);
  if (dupE) throw new HttpError(409, 'Email is already registered', 'EMAIL_TAKEN');

  const isFirst = (db.prepare('SELECT COUNT(*) c FROM users').get() as any).c === 0;
  const hash = await bcrypt.hash(d.password, 10);
  const code = randomCode();
  const ts = now();
  const info = db
    .prepare(
      `INSERT INTO users (first_name, last_name, username, email, password_hash, dob, avatar, verify_code, verify_expires, role, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      d.first_name,
      d.last_name,
      d.username,
      d.email,
      hash,
      d.dob || '',
      d.avatar || null,
      code,
      ts + 24 * 3600 * 1000,
      isFirst ? 'admin' : 'user',
      ts,
    );
  const userId = Number(info.lastInsertRowid);
  db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(userId);
  db.prepare('INSERT INTO creator_balances (user_id, total_balance, available_balance, updated_at) VALUES (?,0,0,?)').run(userId, ts);

  const bonus = Number(getSetting<{ amount: number }>('registration_bonus', { amount: 500 }).amount || 0);
  if (bonus > 0) creditCoins(userId, bonus, 'welcome_bonus', {});
  notify(userId, 'system', null, null, `Welcome to ROMAONE! You received ${bonus} welcome coins.`, true);

  const mail = await sendEmail(d.email, 'Verify your ROMAONE account', code, 'verify');
  createSession(res, userId, false, req.headers['user-agent'], req.ip);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as any;
  res.status(201).json({
    user: publicUser(user, userId),
    email_verification: {
      delivered: mail.delivered,
      delivery: mail.delivery,
      notice: mail.delivered ? 'Verification email sent.' : `Email delivery is not configured. Your verification code: ${code}`,
    },
  });
});

router.post('/login', async (req, res) => {
  const identifier = String(req.body?.identifier || '').trim();
  const password = String(req.body?.password || '');
  const remember = !!req.body?.remember;
  if (!identifier || !password) throw new HttpError(400, 'Email/username and password are required');

  const user = db.prepare('SELECT * FROM users WHERE email = ? OR username = ?').get(identifier, identifier) as any;
  if (!user) throw new HttpError(401, 'Invalid credentials', 'INVALID_CREDENTIALS');
  if (user.status === 'banned') throw new HttpError(403, 'This account has been banned', 'BANNED');
  if (user.status === 'suspended') throw new HttpError(403, 'This account is suspended', 'SUSPENDED');
  if (user.status === 'deactivated') throw new HttpError(403, 'This account is deactivated', 'DEACTIVATED');
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) throw new HttpError(401, 'Invalid credentials', 'INVALID_CREDENTIALS');

  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), user.id);
  db.prepare('INSERT INTO login_history (user_id, ip, ua, created_at) VALUES (?,?,?,?)').run(user.id, req.ip || '', req.headers['user-agent'] || '', now());
  createSession(res, user.id, remember, req.headers['user-agent'], req.ip);
  res.json({ user: publicUser(user, user.id) });
});

router.post('/logout', (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({
    user: publicUser(req.user, req.user!.id),
    email_configured: emailProviderConfigured(),
    google_enabled: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  });
});

router.post('/verify-email', requireAuth, (req, res) => {
  const code = String(req.body?.code || '').trim();
  const u = db.prepare('SELECT id, email, verify_code, verify_expires, email_verified FROM users WHERE id = ?').get(req.user!.id) as any;
  if (u.email_verified) return res.json({ verified: true, already: true });
  if (!u.verify_code || u.verify_code !== code) throw new HttpError(400, 'Invalid verification code');
  if (u.verify_expires && u.verify_expires < now()) throw new HttpError(400, 'Verification code expired');
  db.prepare('UPDATE users SET email_verified = 1, verify_code = NULL, verify_expires = NULL WHERE id = ?').run(u.id);
  res.json({ verified: true });
});

router.post('/resend-verification', requireAuth, async (req, res) => {
  const u = db.prepare('SELECT id, email, email_verified FROM users WHERE id = ?').get(req.user!.id) as any;
  if (u.email_verified) return res.json({ delivered: true, already: true });
  const code = randomCode();
  db.prepare('UPDATE users SET verify_code = ?, verify_expires = ? WHERE id = ?').run(code, now() + 24 * 3600 * 1000, u.id);
  const mail = await sendEmail(u.email, 'Verify your ROMAONE account', code, 'verify');
  res.json({
    delivered: mail.delivered,
    notice: mail.delivered ? 'Verification email sent.' : `Email delivery is not configured. Your verification code: ${code}`,
  });
});

router.post('/forgot-password', async (req, res) => {
  const email = String(req.body?.email || '').trim();
  const user = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email) as any;
  if (user) {
    const code = randomCode();
    db.prepare('UPDATE users SET reset_code = ?, reset_expires = ? WHERE id = ?').run(code, now() + 30 * 60 * 1000, user.id);
    const mail = await sendEmail(email, 'Reset your ROMAONE password', code, 'reset');
    res.json({
      sent: true,
      delivered: mail.delivered,
      notice: mail.delivered
        ? 'If the email exists, a reset code was sent.'
        : 'Email delivery is not configured on this server, so the reset code was recorded locally. Ask an administrator to read it from the admin panel outbox.',
    });
    return;
  }
  res.json({ sent: true, delivered: false, notice: 'If the email exists, a reset code was sent.' });
});

router.post('/reset-password', async (req, res) => {
  const email = String(req.body?.email || '').trim();
  const code = String(req.body?.code || '').trim();
  const password = String(req.body?.password || '');
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  const user = db.prepare('SELECT id, reset_code, reset_expires FROM users WHERE email = ?').get(email) as any;
  if (!user || !user.reset_code || user.reset_code !== code) throw new HttpError(400, 'Invalid reset code');
  if (user.reset_expires < now()) throw new HttpError(400, 'Reset code expired');
  const hash = await bcrypt.hash(password, 10);
  db.prepare('UPDATE users SET password_hash = ?, reset_code = NULL, reset_expires = NULL WHERE id = ?').run(hash, user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  res.json({ ok: true });
});

// ---- Google OAuth (only active when GOOGLE_CLIENT_ID / SECRET are configured) ----
router.get('/google/start', (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    res.status(503).json({ error: 'Google login is not configured on this server.' });
    return;
  }
  const state = randomToken(16);
  res.cookie('roma_oauth_state', state, { httpOnly: true, sameSite: 'lax', maxAge: 10 * 60 * 1000, path: '/' });
  const redirect = `${req.protocol}://${req.get('host')}/api/auth/google/callback`;
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', process.env.GOOGLE_CLIENT_ID);
  url.searchParams.set('redirect_uri', redirect);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', state);
  res.redirect(url.toString());
});

router.get(
  '/google/callback',
  asyncHandler(async (req, res) => {
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      res.redirect('/?auth_error=google_unconfigured');
      return;
    }
    if (!state || state !== req.cookies?.['roma_oauth_state']) {
      res.redirect('/?auth_error=invalid_state');
      return;
    }
    res.clearCookie('roma_oauth_state', { path: '/' });
    const redirect = `${req.protocol}://${req.get('host')}/api/auth/google/callback`;
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirect,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) {
      res.redirect('/?auth_error=google_exchange');
      return;
    }
    const tokenJson: any = await tokenRes.json();
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!infoRes.ok) {
      res.redirect('/?auth_error=google_profile');
      return;
    }
    const info: any = await infoRes.json();
    const email = String(info.email || '').toLowerCase();
    if (!email) {
      res.redirect('/?auth_error=google_email');
      return;
    }
    let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as any;
    if (!user) {
      const base = (info.given_name || 'Roma').replace(/[^a-zA-Z]/g, '') || 'Roma';
      const last = (info.family_name || 'One').replace(/[^a-zA-Z]/g, '') || 'One';
      let username = `${base}${Math.floor(Math.random() * 9000 + 1000)}`.toLowerCase().slice(0, 24);
      while (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
        username = `${base}${Math.floor(Math.random() * 90000 + 10000)}`.toLowerCase().slice(0, 24);
      }
      const ts = now();
      const isFirst = (db.prepare('SELECT COUNT(*) c FROM users').get() as any).c === 0;
      const info2 = db
        .prepare(
          `INSERT INTO users (first_name, last_name, username, email, password_hash, avatar, email_verified, role, created_at)
           VALUES (?,?,?,?,?,?,1,?,?)`,
        )
        .run(base, last, username, email, await bcrypt.hash(randomToken(16), 10), info.picture || null, isFirst ? 'admin' : 'user', ts);
      const uid = Number(info2.lastInsertRowid);
      db.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(uid);
      db.prepare('INSERT INTO creator_balances (user_id, total_balance, available_balance, updated_at) VALUES (?,0,0,?)').run(uid, ts);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    }
    if (user.status === 'banned' || user.status === 'suspended' || user.status === 'deactivated') {
      res.redirect('/?auth_error=account_unavailable');
      return;
    }
    createSession(res, user.id, true, req.headers['user-agent'], req.ip);
    res.redirect('/');
  }),
);

export default router;
