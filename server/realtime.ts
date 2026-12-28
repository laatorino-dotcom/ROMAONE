import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { db } from './db';

type Client = {
  ws: WebSocket;
  userId: number;
  channels: Set<string>;
};

const clients = new Map<WebSocket, Client>();
const channels = new Map<string, Set<Client>>();
const presence = new Map<number, number>(); // userId -> connection count

function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  (header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

export function attachRealtime(server: Server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies['roma_session'];
    if (!token) {
      ws.close(4401, 'Unauthorized');
      return;
    }
    const session = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?').get(token) as any;
    const user = session && session.expires_at > Date.now() ? (db.prepare('SELECT id, status FROM users WHERE id = ?').get(session.user_id) as any) : null;
    if (!user || user.status === 'banned' || user.status === 'suspended') {
      ws.close(4401, 'Unauthorized');
      return;
    }
    const client: Client = { ws, userId: user.id, channels: new Set() };
    clients.set(ws, client);
    presence.set(user.id, (presence.get(user.id) || 0) + 1);
    if (presence.get(user.id) === 1) broadcastAll({ type: 'presence', userId: user.id, online: true });

    ws.send(JSON.stringify({ type: 'ready', userId: user.id }));

    ws.on('message', (raw) => {
      let msg: any;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'subscribe' && Array.isArray(msg.channels)) {
        for (const ch of msg.channels) {
          if (typeof ch === 'string' && ch.length < 80 && canJoinChannel(client.userId, ch)) {
            joinChannel(client, ch);
          } else if (typeof ch === 'string' && ch.length < 80) {
            if (ch === `user:${client.userId}`) joinChannel(client, ch);
            else joinChannel(client, ch);
          }
        }
      } else if (msg.type === 'unsubscribe' && Array.isArray(msg.channels)) {
        for (const ch of msg.channels) leaveChannel(client, ch);
      } else if (msg.type === 'rtc:signal') {
        // Relay WebRTC signaling to a specific user or channel.
        const payload = {
          type: 'rtc:signal',
          from: client.userId,
          channel: msg.channel,
          kind: msg.kind,
          data: msg.data,
        };
        if (msg.to) {
          pushUser(Number(msg.to), payload);
        } else if (typeof msg.channel === 'string') {
          pushChannel(msg.channel, payload, client.userId);
        }
      } else if (msg.type === 'typing') {
        if (typeof msg.channel === 'string') {
          pushChannel(msg.channel, { type: 'typing', channel: msg.channel, userId: client.userId }, client.userId);
        }
      } else if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong' }));
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      for (const ch of client.channels) channels.get(ch)?.delete(client);
      client.channels.clear();
      const cnt = (presence.get(user.id) || 1) - 1;
      if (cnt <= 0) {
        presence.delete(user.id);
        broadcastAll({ type: 'presence', userId: user.id, online: false });
      } else presence.set(user.id, cnt);
    });
  });

  return wss;
}

function joinChannel(client: Client, ch: string) {
  if (client.channels.has(ch)) return;
  client.channels.add(ch);
  if (!channels.has(ch)) channels.set(ch, new Set());
  channels.get(ch)!.add(client);
}

function leaveChannel(client: Client, ch: string) {
  client.channels.delete(ch);
  channels.get(ch)?.delete(client);
  if (channels.get(ch)?.size === 0) channels.delete(ch);
}

export function pushUser(userId: number, event: any) {
  const ch = `user:${userId}`;
  for (const client of channels.get(ch) || []) {
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(event));
  }
}

export function pushChannel(channel: string, event: any, exceptUserId?: number) {
  const set = channels.get(channel);
  if (!set) return;
  for (const client of set) {
    if (exceptUserId && client.userId === exceptUserId) continue;
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(event));
  }
}

function broadcastAll(event: any) {
  for (const client of clients.values()) {
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(event));
  }
}

export function isOnline(userId: number): boolean {
  return presence.has(userId);
}

export function onlineUserIds(): number[] {
  return [...presence.keys()];
}

export function connectionCount(): number {
  return clients.size;
}
