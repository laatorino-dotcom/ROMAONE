import React, { useCallback, useEffect, useState } from 'react';
import { api, errMsg, fullName } from '../lib/api';
import { useAuth, useRoute } from '../lib/store';
import { useNotify } from '../lib/notify';
import { Avatar, Empty, ErrorBox, Icon, Loading, Spinner } from '../components/ui';
import { useWs } from '../lib/ws';

type Tab = 'friends' | 'requests' | 'suggestions' | 'followers' | 'following';

export default function Friends() {
  const { user } = useAuth() as any;
  const { query, navigate } = useRoute() as any;
  const notify = useNotify();
  const initialTab = (query?.get?.('tab') as Tab) || 'friends';
  const [tab, setTab] = useState<Tab>(initialTab);
  const viewId = Number(query?.get?.('id') || 0) || Number(user?.id || 0);
  const isMe = viewId === Number(user?.id || 0);

  const [friends, setFriends] = useState<any[]>([]);
  const [incoming, setIncoming] = useState<any[]>([]);
  const [outgoing, setOutgoing] = useState<any[]>([]);
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [followers, setFollowers] = useState<any[]>([]);
  const [following, setFollowing] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const f = await api('/friends');
      setFriends(f.friends || []);
      setIncoming(f.incoming || []);
      setOutgoing(f.outgoing || []);
      const s = await api('/suggestions').catch(() => ({ users: [] }));
      setSuggestions(s.users || []);
      const fl = await api(`/users/${viewId}/followers`).catch(() => ({ users: [] }));
      setFollowers(fl.users || []);
      const fg = await api(`/users/${viewId}/following`).catch(() => ({ users: [] }));
      setFollowing(fg.users || []);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [viewId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useWs((m: any) => {
    if (!m) return;
    if (['friend:request', 'friend:accepted', 'friend:removed', 'follow:new', 'follow'].includes(m.type)) load();
  }, [load]);

  const act = async (key: number, fn: () => Promise<any>, msg?: string) => {
    setBusy(key);
    try {
      await fn();
      if (msg) notify(msg);
      await load();
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(null);
    }
  };

  const request = (id: number) => act(id, () => api(`/friends/request/${id}`, { method: 'POST', body: {} }), 'Friend request sent');
  const accept = (id: number) => act(id, () => api(`/friends/respond/${id}`, { method: 'POST', body: { action: 'accept' } }), 'Friend added');
  const decline = (id: number) => act(id, () => api(`/friends/respond/${id}`, { method: 'POST', body: { action: 'decline' } }), 'Request declined');
  const cancel = (id: number) => act(id, () => api(`/friends/cancel/${id}`, { method: 'POST', body: {} }), 'Request cancelled');
  const unfriend = (id: number) => { if (window.confirm('Remove this friend?')) act(id, () => api(`/friends/${id}`, { method: 'DELETE' }), 'Friend removed'); };
  const follow = (id: number) => act(id, () => api(`/follow/${id}`, { method: 'POST', body: {} }), 'Following');
  const unfollow = (id: number) => act(id, () => api(`/follow/${id}`, { method: 'DELETE' }), 'Unfollowed');

  const Row = ({ u, children, sub }: { u: any; children?: React.ReactNode; sub?: string }) => (
    <div className="list-row">
      <button onClick={() => navigate(`/profile/${u.id}`)} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <div className="relative">
          <Avatar user={u} size={44} />
          {u.online && <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2" style={{ background: 'var(--green)', borderColor: 'var(--bg)' }} />}
        </div>
        <span className="min-w-0">
          <span className="block truncate text-sm font-bold">{fullName(u)}{u.verified ? ' ✓' : ''}</span>
          <span className="faint block truncate text-xs">@{u.username}{sub ? ` · ${sub}` : ''}</span>
        </span>
      </button>
      <div className="flex flex-none items-center gap-1.5">{children}</div>
    </div>
  );

  const match = (list: any[]) => list.filter((u) => !q.trim() || `${u.first_name} ${u.last_name} ${u.username}`.toLowerCase().includes(q.trim().toLowerCase()));

  const tabs: [Tab, string, string, number?][] = [
    ['friends', 'Friends', 'users', friends.length],
    ['requests', 'Requests', 'user-plus', incoming.length + outgoing.length],
    ['suggestions', 'Suggestions', 'sparkles', suggestions.length],
    ['followers', isMe ? 'Followers' : 'Their Followers', 'star', followers.length],
    ['following', isMe ? 'Following' : 'Their Following', 'heart', following.length],
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="glass flex flex-wrap items-center gap-2 p-3">
        <h2 className="h2 flex items-center gap-2"><Icon name="users" size={20} /> Friends</h2>
        <div className="relative ml-auto min-w-[180px] flex-1 sm:max-w-xs">
          <input className="input" placeholder="Search people..." value={q} onChange={(e) => setQ(e.target.value)} />
          <Icon name="search" size={15} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 opacity-60" />
        </div>
        <button className="btn btn-sm btn-ghost" onClick={load}><Icon name="refresh" size={15} /> Refresh</button>
      </div>

      <div className="tab-row">
        {tabs.map(([k, label, ic, count]) => (
          <button key={k} className={`tab ${tab === k ? 'tab-active' : ''}`} onClick={() => setTab(k)}>
            <Icon name={ic} size={15} /> {label}
            {!!count && <span className="badge">{count}</span>}
          </button>
        ))}
      </div>

      {loading ? (
        <Loading label="Loading your people..." />
      ) : err ? (
        <ErrorBox message={err} onRetry={load} />
      ) : (
        <div className="glass card flex flex-col gap-1">
          {tab === 'friends' && (match(friends).length === 0 ? <Empty icon="users" title="No friends yet" text="Find people in Suggestions and send friend requests." action={{ label: 'See Suggestions', onClick: () => setTab('suggestions') }} /> :
            match(friends).map((u) => (
              <Row key={u.id} u={u} sub={u.online ? 'Online' : 'Friend'}>
                <button className="btn btn-sm btn-ghost" onClick={() => navigate(`/messages/${u.id}?user=${u.id}`)}><Icon name="message" size={15} /> Message</button>
                <button className="icon-btn" title="Remove friend" disabled={busy === u.id} onClick={() => unfriend(u.id)}><Icon name="trash" size={15} /></button>
              </Row>
            )))}

          {tab === 'requests' && (
            <>
              <h3 className="h3 mt-1">Incoming ({incoming.length})</h3>
              {incoming.length === 0 ? <p className="muted text-sm">No incoming requests.</p> :
                incoming.map((u) => (
                  <Row key={u.id} u={u} sub="wants to be friends">
                    <button className="btn btn-sm btn-green" disabled={busy === u.id} onClick={() => accept(u.id)}><Icon name="check" size={15} /> Accept</button>
                    <button className="btn btn-sm btn-ghost" disabled={busy === u.id} onClick={() => decline(u.id)}>Decline</button>
                  </Row>
                ))}
              <div className="divider" />
              <h3 className="h3">Sent ({outgoing.length})</h3>
              {outgoing.length === 0 ? <p className="muted text-sm">No sent requests.</p> :
                outgoing.map((u) => (
                  <Row key={u.id} u={u} sub="pending">
                    <button className="btn btn-sm btn-ghost" disabled={busy === u.id} onClick={() => cancel(u.id)}>Cancel</button>
                  </Row>
                ))}
            </>
          )}

          {tab === 'suggestions' && (match(suggestions).length === 0 ? <Empty icon="sparkles" title="No suggestions right now" text="Check back later — suggestions update as the community grows." /> :
            match(suggestions).map((u) => (
              <Row key={u.id} u={u} sub={u.mutual_count ? `${u.mutual_count} mutual` : '@' + u.username}>
                <button className="btn btn-sm btn-primary" disabled={busy === u.id} onClick={() => request(u.id)}><Icon name="user-plus" size={15} /> Add Friend</button>
                <button className="btn btn-sm btn-ghost" onClick={() => navigate(`/profile/${u.id}`)}>View</button>
              </Row>
            )))}

          {tab === 'followers' && (match(followers).length === 0 ? <Empty icon="star" title="No followers yet" text="Share great content to gain followers." /> :
            match(followers).map((u) => (
              <Row key={u.id} u={u} sub="follows you">
                {u.is_following ? (
                  <button className="btn btn-sm btn-ghost" disabled={busy === u.id} onClick={() => unfollow(u.id)}>Following ✓</button>
                ) : (
                  <button className="btn btn-sm btn-primary" disabled={busy === u.id} onClick={() => follow(u.id)}>Follow back</button>
                )}
              </Row>
            )))}

          {tab === 'following' && (match(following).length === 0 ? <Empty icon="heart" title="Not following anyone yet" text="Follow creators to fill your feed with what you love." /> :
            match(following).map((u) => (
              <Row key={u.id} u={u} sub="following">
                <button className="btn btn-sm btn-ghost" disabled={busy === u.id} onClick={() => unfollow(u.id)}>Unfollow</button>
              </Row>
            )))}
        </div>
      )}
    </div>
  );
}
