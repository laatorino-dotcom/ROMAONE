export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Opts = { method?: string; body?: any; signal?: AbortSignal };

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const method = (opts.method || 'GET').toUpperCase();
  const headers: Record<string, string> = { 'x-romao': '1' };
  let body: any;
  if (opts.body instanceof FormData) {
    body = opts.body;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const url = path.startsWith('/api') ? path : '/api' + (path.startsWith('/') ? path : '/' + path);
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body, credentials: 'same-origin', signal: opts.signal });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError(0, 'Network error. Please check your connection and try again.');
  }
  const ct = res.headers.get('content-type') || '';
  const data: any = ct.includes('json') ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || `Request failed (${res.status})`;
    throw new ApiError(res.status, String(msg), data?.code);
  }
  return data as T;
}

export const get = <T = any>(path: string) => api<T>(path);
export const post = <T = any>(path: string, body?: any) => api<T>(path, { method: 'POST', body: body ?? {} });
export const patch = <T = any>(path: string, body?: any) => api<T>(path, { method: 'PATCH', body: body ?? {} });
export const put = <T = any>(path: string, body?: any) => api<T>(path, { method: 'PUT', body: body ?? {} });
export const del = <T = any>(path: string) => api<T>(path, { method: 'DELETE' });

export async function uploadFile(file: File): Promise<{ url: string; type: string; size: number }> {
  const fd = new FormData();
  fd.append('file', file);
  return api('/upload', { method: 'POST', body: fd });
}

export function mediaKind(url: string): 'image' | 'video' | 'audio' | 'file' {
  const u = (url || '').toLowerCase().split('?')[0];
  if (/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/.test(u)) return 'image';
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(u)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|aac|oga)$/.test(u)) return 'audio';
  return 'file';
}

export function timeAgo(ts: number): string {
  if (!ts) return '';
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function fmtNum(n: number): string {
  const v = Number(n) || 0;
  if (v >= 1e6) return (v / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(v);
}

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m >= 60) return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

export function fullName(u: any): string {
  if (!u) return 'Unknown';
  return `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username || 'Unknown';
}

export function errMsg(e: any): string {
  return e?.message || 'Something went wrong';
}
