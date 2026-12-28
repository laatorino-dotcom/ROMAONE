import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errMsg, timeAgo } from '../lib/api';
import { useAuth, useRoute } from '../lib/store';
import { useNotify } from '../lib/notify';
import { useWs, useChannels } from '../lib/ws';
import { Avatar, Empty, ErrorBox, Icon, Loading, Spinner } from '../components/ui';

type N = {
  id: number; type: string; text?: string; body?: string; actor?: any; actor_id?: number;
  read?: number | boolean; created_at: string; target_type?: string; target_id?: number;
  [k: string]: any;
};

const KIND: Record<string, { icon: string; color: string }> = {
  friend_request: { icon: 'user-plus', color: 'var(--blue)' },
  friend_accept: { icon: 'users', color: 'var(--green)' },
  follow: { icon: 'users', color: 'var(--green)' },
  like: { icon: 'heart', color: 'var(--red)' },
  reaction: { icon: 'heart', color: 'var(--red)' },
  comment: { icon: 'comment', color: 'var(--blue)' },
  reply: { icon: 'reply', color: 'var(--blue)' },
  mention: { icon: 'message', color: 'var(--purple, #a855f7)' },
  share: { icon: 'share', color: 'var(--green)' },
  message: { icon: 'message', color: 'var(--blue)' },
  call: { icon: 'phone', color: 'var(--green)' },
  missed_call: { icon: 'phone', color: 'var(--red)' },
  video_call: { icon: 'video', color: 'var(--green)' },
  live: { icon: 'live', color: 'var(--red)' },
  battle: { icon: 'swords', color: 'var(--red)' },
  gift: { icon: 'gift', color: 'var(--pink, #ec4899)' },
  level_up: { icon: 'trophy', color: 'var(--gold, #ffd166)' },
  badge: { icon: 'star', color: 'var(--gold, #ffd166)' },
  rank: { icon: 'trending', color: 'var(--gold, #ffd166)' },
  group_invite: { icon: 'group', color: 'var(--blue)' },
  group: { icon: 'group', color: 'var(--blue)' },
};

export default function Notifications() {
  const notify = useNotify();
  const { navigate } = useRoute();
  const [items, setItems] = useState<N[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [busy, setBusy] = useState(false);
  const [prefs, setPrefs] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    setErr('');
    try {
      const r: any = await api.get('/notifications?limit=80');
      setItems(r.notifications || r.items || []);
    } catch (e) { setErr(errMsg(e)); } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { api.get('/notifications/settings').then((r: any) => setPrefs(r.settings || r || {})).catch(() => {}); }, []);

  const channels = useMemo(() => ['user'], []);
  useChannels(channels);
  useWs((m: any) => {
    if (m.type === 'notification' || m.type === 'notify' || m.type === 'notification:new') {
      const n = m.notification || m.data || m;
      if (n && n.id) setItems((p) => [n, ...p.filter((x) => x.id !== n.id)]);
    }
  });

  const unread = items.filter((n) => !n.read).length;
  const shown = filter === 'unread' ? items.filter((n) => !n.read) : items;

  const markRead = async (n: N) => {
    if (n.read) return;
    try {
      await api.post(`/notifications/${n.id}/read`, {});
      setItems((p) => p.map((x) => (x.id === n.id ? { ...x, read: 1 } : x)));
    } catch { /* ignore single failure */ }
  };

  const open = async (n: N) => {
    markRead(n);
    const t = n.target_type, id = n.target_id ?? n.target_user_id ?? n.post_id ?? n.story_id;
    switch (t) {
      case 'post': return navigate(`/post/${id}`);
      case 'profile': case 'user': return navigate(`/profile/${id}`);
      case 'video': return navigate(`/videos?video=${id}`);
      case 'live': return navigate(`/live/${id}`);
      case 'battle': return navigate(`/battle/${id}`);
      case 'group': return navigate(`/groups/${id}`);
      case 'conversation': case 'message': return navigate(`/messages/${id}`);
      default:
        if (n.link || n.url) return navigate(n.link || n.url);
        if (n.actor?.id) return navigate(`/profile/${n.actor.id}`);
    }
  };

  const markAll = async () => {
    setBusy(true);
    try {
      await api.post('/notifications/read-all', {});
      setItems((p) => p.map((x) => ({ ...x, read: 1 })));
      notify('All notifications marked as read');
    } catch (e) { notify(errMsg(e), 'err'); } finally { setBusy(false); }
  };

  const remove = async (n: N) => {
    try {
      await api.del(`/notifications/${n.id}`);
      setItems((p) => p.filter((x) => x.id !== n.id));
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  const clearAll = async () => {
    if (!window.confirm('Delete all notifications?')) return;
    try {
      await api.del('/notifications');
      setItems([]);
      notify('Notifications cleared');
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  const savePref = async (k: string, v: boolean) => {
    const next = { ...prefs, [k]: v };
    setPrefs(next);
    try { await api.patch('/notifications/settings', { [k]: v }); } catch (e) { notify(errMsg(e), 'err'); }
  };

  const PREF_LABELS: [string, string][] = [
    ['messages', 'Messages'], ['calls', 'Calls'], ['likes', 'Likes'], ['comments', 'Comments'],
    ['followers', 'Followers'], ['live', 'LIVE'], ['gifts', 'Gifts'], ['battle', 'Battle'],
  ];
  // Server and client both accept a prefs object or flat keys; send flat and tolerate either response.
  const prefVal = (k: string) => {
    if (typeof prefs[k] === 'boolean') return prefs[k];
    if (prefs && typeof prefs[k] === 'object' && typeof prefs[k].push !== 'undefined') return !!prefs[k].push;
    if (prefs && typeof prefs[k] === 'object' && typeof prefs[k].enabled !== 'undefined') return !!prefs[k].enabled;
    return true;
  };

  return (
    <div className="anim-rise">
      <div className="card" style={{ padding: 16, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <Icon name="bell" size={22} />
          <h2 className="h2" style={{ margin: 0, flex: 1 }}>
            Notifications {unread > 0 && <span className="badge badge-red">{unread}</span>}
          </h2>
          <button className="btn btn-ghost btn-sm" onClick={markAll} disabled={busy || unread === 0}>Mark all as read</button>
          <button className="btn btn-ghost btn-sm" onClick={clearAll} disabled={items.length === 0}>Clear all</button>
          <button className={`chip ${filter === 'all' ? 'chip-active' : ''}`} onClick={() => setFilter('all')}>All</button>
          <button className={`chip ${filter === 'unread' ? 'chip-active' : ''}`} onClick={() => setFilter('unread')}>Unread</button>
        </div>

        <details style={{ marginTop: 12 }}>
          <summary className="muted" style={{ cursor: 'pointer', fontSize: '.86rem' }}>Notification settings</summary>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
            {PREF_LABELS.map(([k, label]) => (
              <button
                key={k}
                className={`chip ${prefVal(k) ? 'chip-active' : ''}`}
                onClick={() => savePref(k, !prefVal(k))}
                title={`Toggle ${label} notifications`}
              >
                {label}
              </button>
            ))}
          </div>
        </details>
      </div>

      {loading && <Loading label="Loading notifications..." />}
      {err && <ErrorBox message={err} onRetry={load} />}
      {!loading && !err && shown.length === 0 && (
        <Empty icon="bell" title={filter === 'unread' ? 'No unread notifications' : 'No notifications yet'}
          text="Likes, comments, followers, gifts, LIVE and battle updates will appear here." />
      )}

      <div style={{ display: 'grid', gap: 8 }}>
        {shown.map((n) => {
          const k = KIND[n.type] || { icon: 'bell', color: 'var(--blue)' };
          const text = n.text || n.body || n.message || n.type?.replace(/_/g, ' ');
          return (
            <div key={n.id} className={`list-row ${!n.read ? 'glow-blue' : ''}`} style={{ cursor: 'pointer' }} onClick={() => open(n)}>
              <div style={{ position: 'relative', flex: 'none' }}>
                {n.actor ? <Avatar user={n.actor} size={44} /> : (
                  <div style={{ width: 44, height: 44, borderRadius: 14, display: 'grid', placeItems: 'center', background: 'var(--panel-2)', color: k.color }}>
                    <Icon name={k.icon} size={22} />
                  </div>
                )}
                <span style={{ position: 'absolute', right: -6, bottom: -6, width: 22, height: 22, borderRadius: 99, display: 'grid', placeItems: 'center', background: 'var(--panel)', color: k.color, border: '1px solid var(--line)' }}>
                  <Icon name={k.icon} size={13} />
                </span>
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <strong>{n.actor ? (n.actor.name || n.actor.username || 'User') + ' ' : ''}</strong>
                  <span>{text}</span>
                </div>
                <div className="muted" style={{ fontSize: '.78rem', marginTop: 3 }}>{timeAgo(n.created_at)}</div>
              </div>
              {!n.read && <span className="badge badge-blue">New</span>}
              <button className="icon-btn" title="Delete" onClick={(e) => { e.stopPropagation(); remove(n); }}>
                <Icon name="trash" size={16} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
