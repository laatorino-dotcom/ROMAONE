import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errMsg, fmtNum, timeAgo } from '../lib/api';
import { useRoute, useAuth } from '../lib/store';
import { useNotify } from '../lib/notify';
import { Avatar, Empty, ErrorBox, Icon, Loading, Spinner } from '../components/ui';

type Tab = 'all' | 'users' | 'posts' | 'videos' | 'hashtags' | 'music' | 'groups' | 'live';
const TABS: [Tab, string, string][] = [
  ['all', 'All', 'compass'],
  ['users', 'People', 'users'],
  ['posts', 'Posts', 'comment'],
  ['videos', 'Videos', 'video'],
  ['live', 'LIVE', 'live'],
  ['groups', 'Groups', 'group'],
  ['hashtags', 'Hashtags', 'trending'],
  ['music', 'Music', 'music'],
];

const norm = (r: any): any => ({
  users: r?.users || [],
  posts: r?.posts || [],
  videos: r?.videos || [],
  hashtags: r?.hashtags || [],
  music: r?.music || r?.songs || [],
  groups: r?.groups || [],
  live: r?.live || r?.streams || [],
});

export default function Search() {
  const { query, navigate } = useRoute();
  const notify = useNotify();
  const initial = query.get('q') || '';
  const [q, setQ] = useState(initial);
  const [submitted, setSubmitted] = useState(initial);
  const [tab, setTab] = useState<Tab>('all');
  const [res, setRes] = useState<any>(norm({}));
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [recent, setRecent] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('roma_recent_search') || '[]'); } catch { return []; }
  });

  const run = useCallback(async (term: string, t: Tab) => {
    const s = term.trim();
    if (!s) { setRes(norm({})); setErr(''); return; }
    setLoading(true); setErr('');
    try {
      const type = t === 'all' ? '' : `&type=${encodeURIComponent(t)}`;
      const r: any = await api.get(`/search?q=${encodeURIComponent(s)}${type}&limit=24`);
      setRes(norm(r));
      setRecent((prev) => {
        const next = [s, ...prev.filter((x) => x.toLowerCase() !== s.toLowerCase())].slice(0, 8);
        try { localStorage.setItem('roma_recent_search', JSON.stringify(next)); } catch {}
        return next;
      });
    } catch (e) { setErr(errMsg(e)); } finally { setLoading(false); }
  }, []);

  useEffect(() => { if (initial) { setSubmitted(initial); run(initial, tab); } /* eslint-disable-next-line */ }, [initial]);
  useEffect(() => { if (submitted) run(submitted, tab); /* eslint-disable-next-line */ }, [tab]);

  const submit = (e?: React.FormEvent, term?: string) => {
    e?.preventDefault();
    const s = (term ?? q).trim();
    setSubmitted(s);
    const u = new URL(window.location.href);
    if (s) u.searchParams.set('q', s); else u.searchParams.delete('q');
    window.history.replaceState(null, '', u.pathname + u.search);
    run(s, tab);
  };

  const follow = async (u: any) => {
    try {
      if (u.is_following) await api.del(`/follow/${u.id}`);
      else await api.post(`/follow/${u.id}`, {});
      notify(u.is_following ? 'Unfollowed' : 'Following');
      setRes((prev: any) => ({ ...prev, users: prev.users.map((x: any) => x.id === u.id ? { ...x, is_following: !x.is_following } : x) }));
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  const sections: [Tab, string, any[]][] = [
    ['users', 'People', res.users], ['posts', 'Posts', res.posts], ['videos', 'Videos', res.videos],
    ['live', 'LIVE', res.live], ['groups', 'Groups', res.groups], ['hashtags', 'Hashtags', res.hashtags], ['music', 'Music', res.music],
  ];
  const total = sections.reduce((n, s) => n + s[2].length, 0);
  const shownSections = useMemo(() => sections.filter(([t, , arr]) => (tab === 'all' ? arr.length > 0 : t === tab)), [res, tab, sections]);

  const UserRow = (u: any) => (
    <div key={`u${u.id}`} className="list-row" style={{ cursor: 'pointer' }} onClick={() => navigate(`/profile/${u.id}`)}>
      <Avatar user={u} size={44} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div><strong>{u.name || u.full_name || u.username}</strong> <span className="muted">@{u.username}</span></div>
        <div className="muted" style={{ fontSize: '.82rem' }}>{u.bio || (u.followers_count != null ? `${fmtNum(u.followers_count)} followers` : 'ROMAONE member')}</div>
      </div>
      <button className={`btn btn-sm ${u.is_following ? 'btn-ghost' : 'btn-primary'}`} onClick={(e) => { e.stopPropagation(); follow(u); }}>
        {u.is_following ? 'Following' : 'Follow'}
      </button>
    </div>
  );

  return (
    <div className="anim-rise">
      <form className="card" onSubmit={submit} style={{ padding: 14, marginBottom: 12, display: 'flex', gap: 8 }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--muted)' }}><Icon name="search" size={18} /></span>
          <input className="input" style={{ paddingLeft: 38 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people, posts, videos, hashtags, groups, LIVE, music..." autoFocus />
        </div>
        <button className="btn btn-primary" type="submit">Search</button>
      </form>

      {!submitted && recent.length > 0 && (
        <div className="card" style={{ padding: 14, marginBottom: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
            <strong>Recent searches</strong>
            <button className="btn btn-ghost btn-sm" onClick={() => { setRecent([]); localStorage.removeItem('roma_recent_search'); }}>Clear</button>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {recent.map((r) => <button key={r} className="chip" onClick={() => { setQ(r); submit(undefined, r); }}>{r}</button>)}
          </div>
        </div>
      )}

      <div className="tab-row" style={{ marginBottom: 12 }}>
        {TABS.map(([t, label, icon]) => (
          <button key={t} className={`chip ${tab === t ? 'chip-active' : ''}`} onClick={() => setTab(t)}>
            <Icon name={icon} size={15} /> {label}
          </button>
        ))}
      </div>

      {loading && <Loading label="Searching ROMAONE..." />}
      {err && <ErrorBox message={err} onRetry={() => run(submitted, tab)} />}

      {!loading && !err && submitted && total === 0 && (
        <Empty icon="search" title="No results" text={`Nothing found for "${submitted}". Try another keyword or filter.`} />
      )}

      {!loading && !err && shownSections.map(([t, label, arr]) => (
        <div key={t} className="card" style={{ padding: 14, marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <h3 className="h3" style={{ margin: 0 }}>{label} <span className="muted" style={{ fontWeight: 400, fontSize: '.85rem' }}>({arr.length})</span></h3>
            {tab === 'all' && arr.length > 6 && <button className="btn btn-ghost btn-sm" onClick={() => setTab(t)}>See all</button>}
          </div>

          {t === 'users' && arr.slice(0, 8).map((u: any) => <UserRow key={u.id} {...u} />)}

          {t === 'posts' && arr.slice(0, 8).map((p: any) => (
            <div key={`p${p.id}`} className="list-row" style={{ cursor: 'pointer' }} onClick={() => navigate(`/post/${p.id}`)}>
              {p.author && <Avatar user={p.author} size={40} />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{p.author?.name || p.author?.username || 'Post'} <span className="muted" style={{ fontWeight: 400, fontSize: '.8rem' }}>· {timeAgo(p.created_at)}</span></div>
                <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.content || p.text || '(media post)'}</div>
              </div>
              <span className="muted" style={{ fontSize: '.8rem' }}><Icon name="heart" size={13} /> {fmtNum(p.likes_count ?? p.reactions_count ?? 0)}</span>
            </div>
          ))}

          {t === 'videos' && arr.slice(0, 8).map((v: any) => (
            <div key={`v${v.id}`} className="list-row" style={{ cursor: 'pointer' }} onClick={() => navigate(`/videos?video=${v.id}`)}>
              <div style={{ width: 44, height: 60, borderRadius: 10, overflow: 'hidden', background: '#000', flex: 'none' }}>
                {(v.cover || v.cover_url || v.thumbnail) && <img src={v.cover || v.cover_url || v.thumbnail} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{v.author?.name || v.author?.username || 'Video'}</div>
                <div className="muted" style={{ fontSize: '.84rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v.description || v.caption || 'Short video'}</div>
              </div>
              <span className="muted" style={{ fontSize: '.8rem' }}><Icon name="eye" size={13} /> {fmtNum(v.views_count ?? v.views ?? 0)}</span>
            </div>
          ))}

          {t === 'live' && arr.slice(0, 8).map((s: any) => (
            <div key={`l${s.id}`} className="list-row" style={{ cursor: 'pointer' }} onClick={() => navigate(`/live/${s.id}`)}>
              {s.host && <Avatar user={s.host} size={40} />}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}><span className="badge badge-red">LIVE</span> {s.title}</div>
                <div className="muted" style={{ fontSize: '.84rem' }}>{s.host?.name || s.host?.username} · {fmtNum(s.viewers_count ?? 0)} watching</div>
              </div>
            </div>
          ))}

          {t === 'groups' && arr.slice(0, 8).map((g: any) => (
            <div key={`g${g.id}`} className="list-row" style={{ cursor: 'pointer' }} onClick={() => navigate(`/groups/${g.id}`)}>
              <Avatar user={{ name: g.name, avatar: g.avatar || g.avatar_url, username: g.name }} size={44} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{g.name} {g.is_private ? <span className="badge">Private</span> : null}</div>
                <div className="muted" style={{ fontSize: '.84rem' }}>{g.members_count != null ? `${fmtNum(g.members_count)} members` : g.description || 'Group'}</div>
              </div>
            </div>
          ))}

          {t === 'hashtags' && arr.slice(0, 20).map((h: any) => {
            const tag = h.tag || h.hashtag || h.name;
            return (
              <div key={`h${tag}`} className="list-row" style={{ cursor: 'pointer' }} onClick={() => navigate(`/search?q=${encodeURIComponent('#' + String(tag).replace(/^#/, ''))}`)}>
                <div style={{ width: 40, height: 40, borderRadius: 12, display: 'grid', placeItems: 'center', background: 'var(--panel-2)' }}><Icon name="trending" size={19} /></div>
                <div style={{ flex: 1 }}><strong>#{String(tag).replace(/^#/, '')}</strong></div>
                <span className="muted" style={{ fontSize: '.82rem' }}>{fmtNum(h.count ?? h.posts_count ?? 0)} posts</span>
              </div>
            );
          })}

          {t === 'music' && arr.slice(0, 12).map((m: any) => (
            <div key={`m${m.id ?? m.title}`} className="list-row">
              {m.album_cover || m.cover ? <img src={m.album_cover || m.cover} alt="" style={{ width: 44, height: 44, borderRadius: 10, objectFit: 'cover' }} /> : (
                <div style={{ width: 44, height: 44, borderRadius: 10, display: 'grid', placeItems: 'center', background: 'var(--panel-2)' }}><Icon name="music" size={18} /></div>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{m.title}</div>
                <div className="muted" style={{ fontSize: '.84rem' }}>{m.artist} {m.album ? `· ${m.album}` : ''}</div>
              </div>
              {m.external_url && <a className="btn btn-ghost btn-sm" href={m.external_url} target="_blank" rel="noreferrer noopener">Open</a>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
