import { useEffect, useRef } from 'react';

type Handler = (ev: any) => void;

const handlers = new Set<Handler>();
const channelRefs = new Map<string, number>();
let socket: WebSocket | null = null;
let opened = false;
let reconnectDelay = 800;
let subscribed = new Set<string>();
const queue: any[] = [];

function rawSend(msg: any) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  else queue.push(msg);
}

function syncChannels() {
  if (!opened) return;
  const want = new Set(channelRefs.keys());
  wanted.forEach((ch) => {
    if (!subscribed.has(ch) && socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'subscribe', channels: [ch] }));
      subscribed.add(ch);
    }
  });
  wanted.forEach((ch) => {
    if (subscribed.has(ch) && !want.has(ch)) {
      socket?.send(JSON.stringify({ type: 'unsubscribe', channels: [ch] }));
      subscribed.delete(ch);
    }
  });
}

function connect() {
  if (typeof window === 'undefined') return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  try {
    socket = new WebSocket(`${proto}://${window.location.host}/ws`);
  } catch {
    return;
  }
  socket.onopen = () => {
    opened = true;
    reconnectDelay = 800;
    subscribed = new Set();
    const chs = [...channelRefs.keys()];
    if (chs.length) socket!.send(JSON.stringify({ type: 'subscribe', channels: chs }));
    subscribed = new Set(chs);
    while (queue.length && socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(queue.shift()));
    }
  };
  socket.onmessage = (m) => {
    let ev: any;
    try {
      ev = JSON.parse(String(m.data));
    } catch {
      return;
    }
    if (!ev || typeof ev !== 'object') return;
    handlers.forEach((h) => {
      try {
        h(ev);
      } catch {
        /* isolate handler failures */
      }
    });
  };
  socket.onclose = () => {
    opened = false;
    subscribed = new Set();
    socket = null;
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(6000, reconnectDelay * 1.6);
  };
  socket.onerror = () => {
    /* onclose handles reconnect */
  };
}

export function wsSend(msg: any) {
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
  else {
    queue.push(msg);
    if (queue.length > 50) queue.shift();
    connect();
  }
}

export function addChannels(list: string[]) {
  connect();
  list.forEach((ch) => {
    if (!ch) return;
    channelRefs.set(ch, (channelRefs.get(ch) || 0) + 1);
  });
  syncChannels();
}

export function removeChannels(list: string[]) {
  list.forEach((ch) => {
    const n = (channelRefs.get(ch) || 0) - 1;
    if (n <= 0) channelRefs.delete(ch);
    else channelRefs.set(ch, n);
  });
  syncChannels();
}

export function useWs(handler: Handler) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const h: Handler = (ev) => ref.current(ev);
    handlers.add(h);
    return () => {
      handlers.delete(h);
    };
  }, []);
}

/** Subscribe to a set of realtime channels for the lifetime of the calling component. */
export function useChannels(channels: string[]) {
  const key = channels.filter(Boolean).join('|');
  useEffect(() => {
    const list = key ? key.split('|') : [];
    if (!list.length) return;
    addChannels(list);
    return () => removeChannels(list);
  }, [key]);
}

export function useRealtime(handler: Handler, channels: string[] = []) {
  useWs(handler);
  useChannels(channels);
}
