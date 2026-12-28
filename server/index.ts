import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { db, UPLOAD_DIR } from './db';
import { attachUser } from './auth';
import { attachRealtime } from './realtime';
import { HttpError, requireClientHeader } from './util';
import { sweepBattles, sweepCalls } from './routes/live';
import { recomputeAllAwards } from './economy';

import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import socialRoutes from './routes/social';
import messengerRoutes from './routes/messenger';
import walletRoutes from './routes/wallet';
import notificationRoutes from './routes/notifications';
import liveRoutes from './routes/live';
import adminRoutes from './routes/admin';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(cookieParser());

// Baseline security headers.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; " +
      "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; " +
      "connect-src 'self' ws: wss: https:; frame-ancestors 'self'; base-uri 'self'",
  );
  next();
});

app.use(attachUser);
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, name: 'ROMAONE', time: Date.now() });
});

// CSRF-lite: state-changing API calls must carry a same-origin custom header.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (req.path === '/health') return next();
  return requireClientHeader(req, res, next);
});

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api', userRoutes);
app.use('/api', socialRoutes);
app.use('/api', messengerRoutes);
app.use('/api', walletRoutes);
app.use('/api', notificationRoutes);
app.use('/api', liveRoutes);

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', index: false, dotfiles: 'deny' }));

const distDir = path.join(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  app.get(/^\/(?!api|uploads|ws).*/, (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.type('text/plain').send('ROMAONE API is running. Build the client with `npm run build`.');
  });
}

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Centralized error handler (never leaks stack traces to clients).
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Payload too large' });
    return;
  }
  if (err?.code === 'SQLITE_CONSTRAINT_UNIQUE') {
    res.status(409).json({ error: 'This value is already in use' });
    return;
  }
  console.error('[romaone] request failed:', err?.message || err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

const PORT = Number(process.env.PORT) || 3001;
const server = http.createServer(app);
attachRealtime(server);

// Background sweepers: expire battles and missed calls automatically.
const sweep = () => {
  try {
    sweepBattles();
    sweepCalls();
  } catch (e: any) {
    console.error('[romaone] sweeper error:', e?.message || e);
  }
};
setInterval(sweep, 15000).unref();
setTimeout(() => {
  try {
    recomputeAllAwards();
  } catch (e: any) {
    console.error('[romaone] initial award recompute failed:', e?.message || e);
  }
}, 500).unref();

// Expire sessions periodically.
setInterval(() => {
  try {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  } catch {
    /* ignore */
  }
}, 3600000).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ROMAONE server listening on http://0.0.0.0:${PORT}`);
});
