import type { Request, Response, NextFunction } from 'express';
import crypto from 'node:crypto';

export const nowMs = () => Date.now();

export class HttpError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => any) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function parseId(v: any): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid identifier');
  return n;
}

export function jsonParse<T>(raw: any, fallback: T): T {
  if (raw == null || raw === '') return fallback;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
export const randomCode = () => String(crypto.randomInt(100000, 999999));

// ---- In-memory rate limiter (per IP + bucket) ----
const buckets = new Map<string, { count: number; resetAt: number }>();
export function rateLimit(bucket: string, max: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip || 'unknown';
    const key = `${bucket}:${ip}`;
    const t = Date.now();
    let b = buckets.get(key);
    if (!b || b.resetAt < t) {
      b = { count: 0, resetAt: t + windowMs };
      buckets.set(key, b);
    }
    b.count++;
    if (b.count > max) {
      res.status(429).json({ error: 'Too many requests. Please slow down.', code: 'RATE_LIMIT' });
      return;
    }
    next();
  };
}
setInterval(() => {
  const t = Date.now();
  for (const [k, b] of buckets) if (b.resetAt < t) buckets.delete(k);
}, 60000).unref?.();

// ---- Simple anti-bot: require custom header on mutations ----
export function requireClientHeader(req: Request, res: Response, next: NextFunction) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    if (req.headers['x-romao'] !== '1') {
      res.status(403).json({ error: 'Missing client verification header', code: 'FORBIDDEN' });
      return;
    }
  }
  next();
}

export function extractHashtags(text: string): string[] {
  const tags = new Set<string>();
  const re = /#([\p{L}\p{N}_]{1,50})/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text || ''))) tags.add(m[1].toLowerCase());
  return [...tags];
}

export function escapeHtml(s: string) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function cleanText(s: any, max = 5000): string {
  return String(s ?? '').slice(0, max);
}
