import { db, now } from './db';

export function emailProviderConfigured(): boolean {
  return !!(process.env.RESEND_API_KEY || (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS));
}

/**
 * Sends a transactional email. When no provider is configured the message is recorded
 * in the local outbox with delivery='unconfigured' and the app reports that honestly.
 */
export async function sendEmail(to: string, subject: string, code: string, purpose: string): Promise<{ delivered: boolean; delivery: string }> {
  let delivery = 'unconfigured';
  let delivered = false;
  if (process.env.RESEND_API_KEY) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM || 'ROMAONE <onboarding@resend.dev>',
          to: [to],
          subject,
          html: `<div style="background:#050814;color:#e8f2ff;padding:24px;font-family:sans-serif">
            <h2 style="color:#3fa9ff">ROMAONE</h2>
            <p>${subject}</p>
            <p style="font-size:28px;letter-spacing:6px;color:#ff3b3b"><b>${code}</b></p>
            <p style="color:#8fa3bf">One People. One World. One Network.</p></div>`,
        }),
      });
      if (res.ok) {
        delivered = true;
        delivery = 'resend';
      } else {
        delivery = 'resend_failed';
      }
    } catch {
      delivery = 'resend_failed';
    }
  }
  db.prepare('INSERT INTO email_outbox (to_email, subject, code, purpose, delivery, created_at) VALUES (?,?,?,?,?,?)').run(
    to,
    subject,
    code,
    purpose,
    delivery,
    now(),
  );
  return { delivered, delivery };
}

/** Returns the latest code for the logged-in user's own account (used in the in-app verification notice). */
export function latestOwnVerificationCode(userId: number): string | null {
  const u = db.prepare('SELECT email, verify_code FROM users WHERE id = ?').get(userId) as any;
  if (!u || !u.verify_code) return null;
  return u.verify_code;
}
