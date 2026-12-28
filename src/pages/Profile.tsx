import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg, fmtNum, fullName, timeAgo } from '../lib/api';
import { useAuth, useRoute } from '../lib/store';
import { useNotify } from '../lib/notify';
import { on } from '../lib/bus';
import { useWs } from '../lib/ws';
import { Avatar, Empty, ErrorBox, Icon, Loading, Modal, Spinner } from '../components/ui';
import PhotoEditor from '../components/PhotoEditor';
import { PostCard, PostComposer } from './Feed';
import { StoryUpload, StoryViewer, StoryCard } from '../components/Stories';

function n(v: any): number {
  if (Array.isArray(v)) return v.length;
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
}

function tierList(source: any, keys: string[]): any[] {
  for (const k of keys) {
    const v = source?.[k];
    if (Array.isArray(v)) return v;
    if (v && Array.isArray(v.items)) return v.items;
    if (v && Array.isArray(v.badges)) return v.badges;
  }
  return [];
}

/* ------------------------------------------------------------------ Edit Profile modal */
function EditProfile({ open, user: initial, onClose, onSaved }: { open: boolean; user: any; onClose: () => void; onSaved: (u: any) => void }) {
  const notify = useNotify();
  const [form, setForm] = useState<any>({});
  const [avatar, setAvatar] = useState<string | null>(null);
  const [cover, setCover] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ which: 'avatar' | 'cover'; src: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const avatarRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setForm({
      first_name: initial?.first_name || '',
      last_name: initial?.last_name || '',
      username: initial?.username || '',
      bio: initial?.bio || '',
      location: initial?.location || '',
      is_private: !!(initial?.is_private || initial?.profile_private),
      who_can_message: initial?.who_can_message || 'everyone',
      who_can_call: initial?.who_can_call || 'everyone',
    });
    setAvatar(initial?.avatar || null);
    setCover(initial?.cover || null);
    setErr(null);
  }, [open, initial?.id]);

  const pick = (which: 'avatar' | 'cover') => (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => setEditor({ which, src: String(reader.result) });
    reader.readAsDataURL(f);
    e.target.value = '';
  };

  const save = async () => {
    setErr(null);
    if (!String(form.first_name || '').trim()) return setErr('First name is required.');
    if (!/^[a-zA-Z0-9_.]{3,24}$/.test(String(form.username || ''))) return setErr('Username must be 3-24 characters (letters, numbers, _ .).');
    setSaving(true);
    try {
      const payload: any = {
        first_name: String(form.first_name).trim(),
        last_name: String(form.last_name).trim(),
        username: String(form.username).trim(),
        bio: String(form.bio || '').trim(),
        location: String(form.location || '').trim(),
        is_private: !!form.is_private,
        who_can_message: form.who_can_message,
        who_can_call: form.who_can_call,
      };
      if (avatar) payload.avatar = avatar;
      if (cover) payload.cover = cover;
      const r = await api('/users/me', { method: 'PATCH', body: payload });
      notify('Profile saved');
      onSaved(r?.user || { ...initial, ...payload });
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal open={open} onClose={onClose} title="Edit Profile" maxWidth={560}>
        <div className="flex flex-col gap-3">
          {err && <div className="text-sm" style={{ color: 'var(--red)' }}>{err}</div>}
          <div className="relative overflow-hidden rounded-2xl" style={{ height: 120, background: 'var(--bg3)' }}>
            {cover ? <img src={cover} alt="" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center"><Icon name="image" size={28} /></div>}
            <div className="absolute bottom-2 right-2 flex gap-2">
              <button className="btn btn-sm" onClick={() => coverRef.current?.click()}><Icon name="upload" size={14} /> Cover</button>
              {cover && <button className="btn btn-sm btn-ghost" onClick={() => setEditor({ which: 'cover', src: cover })}><Icon name="edit" size={14} /> Edit</button>}
            </div>
            <input ref={coverRef} type="file" accept="image/*" className="hidden" onChange={pick('cover')} />
          </div>
          <div className="flex items-center gap-3">
            <Avatar user={{ ...initial, ...form, avatar }} size={72} />
            <div className="flex flex-wrap gap-2">
              <button className="btn btn-sm" onClick={() => avatarRef.current?.click()}><Icon name="upload" size={14} /> Change photo</button>
              {avatar && <button className="btn btn-sm btn-ghost" onClick={() => setEditor({ which: 'avatar', src: avatar })}><Icon name="edit" size={14} /> Edit</button>}
              <input ref={avatarRef} type="file" accept="image/*" className="hidden" onChange={pick('avatar')} />
            </div>
          </div>
          <div className="grid-2">
            <label className="flex flex-col gap-1"><span className="text-xs font-semibold">First Name</span><input className="input" value={form.first_name} onChange={(e) => setForm({ ...form, first_name: e.target.value })} /></label>
            <label className="flex flex-col gap-1"><span className="text-xs font-semibold">Last Name</span><input className="input" value={form.last_name} onChange={(e) => setForm({ ...form, last_name: e.target.value })} /></label>
          </div>
          <label className="flex flex-col gap-1"><span className="text-xs font-semibold">Username</span><input className="input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
          <label className="flex flex-col gap-1"><span className="text-xs font-semibold">Bio</span><textarea className="input" rows={3} maxLength={300} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} /></label>
          <label className="flex flex-col gap-1"><span className="text-xs font-semibold">Location</span><input className="input" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></label>
          <div className="grid-2">
            <label className="flex flex-col gap-1"><span className="text-xs font-semibold">Who can message me</span>
              <select className="input" value={form.who_can_message} onChange={(e) => setForm({ ...form, who_can_message: e.target.value })}>
                <option value="everyone">Everyone</option><option value="friends">Friends</option><option value="followers">Followers</option><option value="nobody">Nobody</option>
              </select>
            </label>
            <label className="flex flex-col gap-1"><span className="text-xs font-semibold">Who can call me</span>
              <select className="input" value={form.who_can_call} onChange={(e) => setForm({ ...form, who_can_call: e.target.value })}>
                <option value="everyone">Everyone</option><option value="friends">Friends</option><option value="followers">Followers</option><option value="nobody">Nobody</option>
              </select>
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={!!form.is_private} onChange={(e) => setForm({ ...form, is_private: e.target.checked })} /> Private profile (only approved followers see your posts)</label>
          <div className="flex justify-end gap-2">
            <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
            <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? <Spinner size={15} /> : <Icon name="check" size={15} />} Save</button>
          </div>
        </div>
      </Modal>
      <PhotoEditor
        open={!!editor}
        src={editor?.src || null}
        aspect={editor?.which === 'cover' ? 2.4 : 1}
        title={editor?.which === 'cover' ? 'Cover Photo Editor' : 'Profile Photo Editor'}
        onClose={() => setEditor(null)}
        onSaved={(url) => {
          if (editor?.which === 'cover') setCover(url);
          else setAvatar(url);
          setEditor(null);
        }}
      />
    </>
  );
}

/* ------------------------------------------------------------------ Profile main */
export default function Profile({ id: idProp }: { id?: number }) {
  const { user, refresh, patchUser } = useAuth() as any;
  const { query, navigate } = useRoute() as any;
  const notify = useNotify();
  const pid = Number(idProp || query?.get?.('id') || 0) || Number(user?.id || 0);
  const isMe = !!user && pid === Number(user.id);

  const [data, setData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<'posts' | 'videos' | 'highlights' | 'about'>('posts');
  const [posts, setPosts] = useState<any[]>([]);
  const [videos, setVideos] = useState<any[]>([]);
  const [highlights, setHighlights] = useState<any[]>([]);
  const [editOpen, setEditOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stories, setStories] = useState<any[]>([]);
  const [viewerUser, setViewerUser] = useState<number | null>(null);
  const [storyUpload, setStoryUpload] = useState(false);
  const [hlOpen, setHlOpen] = useState<any | null>(null);
  const [hlName, setHlName] = useState('');

  const load = useCallback(async () => {
    if (!pid) return;
    setLoading(true);
    setErr(null);
    try {
      const r = await api(`/users/${pid}`);
      const u = r.user || r.profile || r;
      setData({ ...r, user: u });
      const [pg, vg] = await Promise.all([
        api(`/posts?user_id=${pid}&limit=20`).catch(() => ({ posts: [] })),
        api(`/videos?user_id=${pid}&limit=24`).catch(() => ({ videos: [] })),
      ]);
      setPosts(pg.posts || []);
      setVideos(vg.videos || []);
      api(`/users/${pid}/highlights`).then((h) => setHighlights(h.highlights || h.items || [])).catch(() => {});
      const st = await api('/stories').catch(() => ({ groups: [] }));
      const mine = (st.groups || []).find((g: any) => Number(g.user_id || g.id || g.userId) === pid);
      setStories(mine?.stories || []);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [pid]);

  useEffect(() => {
    load();
  }, [load]);

  useWs((m: any) => {
    if (!m) return;
    if (m.type === 'profile:update' && m.user) {
      if (Number(m.user.id) === pid) setData((d: any) => (d ? { ...d, user: { ...d.user, ...m.user } } : d));
      if (isMe) refresh?.().catch(() => {});
    } else if (m.type === 'follow:new' || m.type === 'friend:new' || m.type === 'follow' || m.type === 'friend') {
      load();
    }
  }, [pid, isMe]);

  const u = useMemo(() => {
    const base = isMe ? { ...(data?.user || {}), ...(user || {}) } : data?.user || {};
    return base;
  }, [data, user, isMe]);

  if (loading && !data) return <Loading label="Loading profile..." />;
  if (err && !data) return (
    <div className="flex flex-col gap-3">
      <ErrorBox message={err} onRetry={load} />
      <button className="btn btn-ghost" onClick={() => navigate('/')}>Back to feed</button>
    </div>
  );
  if (!data) return <Empty icon="user" title="Profile not found" text="This profile doesn't exist or was removed." />;

  const stats = {
    posts: n(u.posts_count ?? data.posts_count ?? posts.length),
    followers: n(u.followers_count ?? u.followers ?? data.followers_count ?? data.followers),
    following: n(u.following_count ?? u.following ?? data.following_count ?? data.following),
    friends: n(u.friends_count ?? data.friends_count ?? u.friends),
    videos: n(u.videos_count ?? data.videos_count ?? videos.length),
  };
  const isFollowing = !!(data.is_following ?? u.is_following ?? u.following);
  const isFriend = !!(data.is_friend ?? u.is_friend ?? data.friend_status === 'accepted' || data.friend_status === 'friends');
  const pendingOut = data.friend_status === 'pending' || data.friend_status === 'outgoing';
  const pendingIn = data.friend_status === 'incoming' || !!u.request_received;
  const canView = isMe || !(u.is_private || u.profile_private) || isFollowing || isFriend;

  const toggleFollow = async () => {
    setBusy(true);
    try {
      await api(isFollowing ? `/follow/${pid}` : `/follow/${pid}`, { method: isFollowing ? 'DELETE' : 'POST', body: {} });
      setData((d: any) => ({ ...d, is_following: !isFollowing, user: { ...d.user, is_following: !isFollowing } }));
      notify(isFollowing ? 'Unfollowed' : 'Following');
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const sendRequest = async () => {
    setBusy(true);
    try {
      const r = await api(`/friends/request/${pid}`, { method: 'POST', body: {} });
      notify(r?.status === 'already_friends' ? 'Already friends' : 'Friend request sent');
      load();
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const respond = async (action: 'accept' | 'decline') => {
    setBusy(true);
    try {
      await api(`/friends/respond/${pid}`, { method: 'POST', body: { action } });
      notify(action === 'accept' ? 'Friend request accepted' : 'Request declined');
      load();
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const unfriend = async () => {
    if (!window.confirm('Remove this friend?')) return;
    setBusy(true);
    try {
      await api(`/friends/${pid}`, { method: 'DELETE' });
      notify('Friend removed');
      load();
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const message = async () => {
    try {
      const c = await api('/conversations', { method: 'POST', body: { user_id: pid } });
      navigate(`/messages/${c.id}`);
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };
  const call = async (video: boolean) => {
    try {
      await (window as any).__romaCall?.(u, video);
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  const block = async () => {
    if (!window.confirm('Block this user? They will not be able to contact you.')) return;
    try {
      await api(`/blocks/${pid}`, { method: 'POST', body: {} });
      notify('User blocked');
      load();
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };
  const report = async () => {
    const reason = window.prompt('Why are you reporting this profile?');
    if (!reason) return;
    try {
      await api('/reports', { method: 'POST', body: { target_type: 'user', target_id: pid, reason } });
      notify('Report submitted. Thank you.');
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  const creatorLevel = Number(u.creator_level || u.creatorLevel || 0);
  const gifterLevel = Number(u.gifter_level || u.gifterLevel || 0);
  const creatorPoints = Number(u.creator_points || u.creatorPoints || 0);
  const creatorRank = u.creator_rank_name || u.creator_rank || 'Bronze Creator';
  const gifterRank = u.gifter_rank_name || u.gifter_rank || 'Bronze Gifter';
  const awards = tierList(data, ['awards', 'play_buttons', 'creator', 'creator_profile']);
  const badges = tierList(data, ['badges', 'badge_collection', 'creator']);
  const giftBalance = Number(u.gift_balance ?? u.creator_balance ?? 0);
  const nextAt = (Math.floor(creatorPoints / 100) + 1) * 100;
  const pct = Math.min(100, Math.round((creatorPoints % 100)));

  const postChanged = (p: any) => {
    if (p?.__deleted) setPosts((list) => list.filter((x) => x.id !== p.id));
    else setPosts((list) => list.map((x) => (x.id === p.id ? p : x)));
  };

  return (
    <div className="flex flex-col gap-3">
      {/* ------------------------------------------------ header */}
      <div className="glass overflow-hidden rounded-3xl">
        <div className="relative" style={{ height: 210 }}>
          {u.cover || u.cover_photo ? (
            <img src={u.cover || u.cover_photo} alt="cover" className="h-full w-full object-cover" />
          ) : (
            <div className="neon-bg h-full w-full" />
          )}
          <div className="absolute inset-0" style={{ background: 'linear-gradient(180deg, transparent 30%, rgba(5,8,20,.85))' }} />
          {isMe && (
            <button className="btn btn-sm absolute right-3 top-3" onClick={() => setEditOpen(true)}>
              <Icon name="edit" size={14} /> Edit cover
            </button>
          )}
        </div>
        <div className="relative px-4 pb-4">
          <div className="-mt-14 flex flex-wrap items-end gap-3">
            <div className="relative">
              <div className="rounded-full" style={{ padding: 3, background: 'linear-gradient(135deg,var(--blue),var(--green),var(--red))' }}>
                <Avatar user={u} size={104} className="!border-4 !border-[color:var(--bg)]" />
              </div>
              {stories.length > 0 && (
                <button className="absolute bottom-0 right-0 h-8 w-8 rounded-full" style={{ background: 'var(--green)', color: '#04120c' }} onClick={() => setViewerUser(pid)} title="View story">
                  <Icon name="play" size={14} filled className="mx-auto" />
                </button>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="h1 flex items-center gap-2">
                {u.first_name} {u.last_name}
                {u.verified && <span className="badge badge-blue"><Icon name="check" size={12} /> Verified</span>}
                {(u.is_private || u.profile_private) && !isMe && <span className="badge"><Icon name="lock" size={12} /> Private</span>}
              </h2>
              <p className="muted text-sm">@{u.username}</p>
              <div className="mt-2 flex flex-wrap gap-2 text-xs">
                <span className="badge badge-blue"><Icon name="star" size={12} /> Lv {creatorLevel} · {creatorRank}</span>
                <span className="badge"><Icon name="crown" size={12} /> Gifter Lv {gifterLevel} · {gifterRank}</span>
                {u.location && <span className="badge"><Icon name="compass" size={12} /> {u.location}</span>}
                <span className="badge"><Icon name="calendar" size={12} /> Joined {u.created_at ? new Date(u.created_at).toLocaleDateString() : '—'}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {isMe ? (
                <>
                  <button className="btn btn-primary btn-sm" onClick={() => setEditOpen(true)}><Icon name="edit" size={15} /> Edit Profile</button>
                  <button className="btn btn-sm" onClick={() => setComposerOpen(true)}><Icon name="plus" size={15} /> New Post</button>
                  <button className="btn btn-sm btn-green" onClick={() => setStoryUpload(true)}><Icon name="sparkles" size={15} /> Add Story</button>
                </>
              ) : (
                <>
                  <button className={`btn btn-sm ${isFollowing ? 'btn-ghost' : 'btn-primary'}`} disabled={busy} onClick={toggleFollow}>
                    <Icon name={isFollowing ? 'check' : 'user-plus'} size={15} /> {isFollowing ? 'Following' : 'Follow'}
                  </button>
                  {isFriend ? (
                    <button className="btn btn-sm btn-ghost" disabled={busy} onClick={unfriend}><Icon name="users" size={15} /> Friends ✓</button>
                  ) : pendingOut ? (
                    <button className="btn btn-sm btn-ghost" disabled={busy} onClick={async () => { try { await api(`/friends/cancel/${pid}`, { method: 'POST', body: {} }); load(); } catch (e) { notify(errMsg(e), 'err'); } }}>Cancel Request</button>
                  ) : pendingIn ? (
                    <>
                      <button className="btn btn-sm btn-green" disabled={busy} onClick={() => respond('accept')}><Icon name="check" size={15} /> Accept</button>
                      <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => respond('decline')}>Decline</button>
                    </>
                  ) : (
                    <button className="btn btn-sm" disabled={busy} onClick={sendRequest}><Icon name="users" size={15} /> Add Friend</button>
                  )}
                  <button className="btn btn-sm btn-ghost" onClick={message}><Icon name="message" size={15} /> Message</button>
                  <button className="icon-btn" title="Audio call" onClick={() => call(false)}><Icon name="phone" size={17} /></button>
                  <button className="icon-btn" title="Video call" onClick={() => call(true)}><Icon name="video" size={17} /></button>
                  <button className="icon-btn" title="Block" onClick={block}><Icon name="block" size={17} /></button>
                  <button className="icon-btn" title="Report" onClick={report}><Icon name="flag" size={17} /></button>
                </>
              )}
            </div>
          </div>

          {u.bio && <p className="mt-3 whitespace-pre-wrap text-sm">{u.bio}</p>}

          <div className="mt-4 flex flex-wrap gap-5 text-sm">
            <span><b className="text-base">{fmtNum(stats.posts)}</b> <span className="muted">Posts</span></span>
            <span><b className="text-base">{fmtNum(stats.videos)}</b> <span className="muted">Videos</span></span>
            <button onClick={() => navigate(`/friends?tab=followers&id=${pid}`)}><b className="text-base">{fmtNum(stats.followers)}</b> <span className="muted">Followers</span></button>
            <button onClick={() => navigate(`/friends?tab=following&id=${pid}`)}><b className="text-base">{fmtNum(stats.following)}</b> <span className="muted">Following</span></button>
            <button onClick={() => navigate('/friends')}><b className="text-base">{fmtNum(stats.friends)}</b> <span className="muted">Friends</span></button>
          </div>
        </div>
      </div>

      {/* ------------------------------------------------ levels & balance */}
      <div className="grid gap-3 md:grid-cols-3">
        <div className="glass card">
          <p className="faint text-xs uppercase tracking-wider">Creator Level</p>
          <p className="mt-1 flex items-center gap-2 text-lg font-extrabold"><Icon name="star" size={18} /> Lv {creatorLevel} <span className="muted text-sm font-semibold">{creatorRank}</span></p>
          <div className="progress mt-2"><div style={{ width: `${pct}%` }} /></div>
          <p className="muted mt-1 text-xs">{fmtNum(creatorPoints)} Creator Points · next level at {fmtNum(nextAt)}</p>
        </div>
        <div className="glass card">
          <p className="faint text-xs uppercase tracking-wider">Gifter Level</p>
          <p className="mt-1 flex items-center gap-2 text-lg font-extrabold"><Icon name="crown" size={18} /> Lv {gifterLevel} <span className="muted text-sm font-semibold">{gifterRank}</span></p>
          <p className="muted mt-1 text-xs">Total gift coins spent: {fmtNum(Number(u.total_gift_coins_spent ?? u.gifter_points ?? 0))}</p>
        </div>
        <div className="glass card">
          <p className="faint text-xs uppercase tracking-wider">Gift Balance</p>
          <p className="mt-1 flex items-center gap-2 text-lg font-extrabold"><Icon name="coin" size={18} className="text-[color:var(--green)]" /> {fmtNum(giftBalance)}</p>
          <p className="muted mt-1 text-xs">Coin balance: {fmtNum(Number(u.coin_balance ?? 0))} · Points: {fmtNum(Number(u.points ?? creatorPoints))}</p>
          {isMe && <button className="btn btn-sm btn-green mt-2" onClick={() => navigate('/wallet')}><Icon name="wallet" size={15} /> My Wallet</button>}
        </div>
      </div>

      {/* ------------------------------------------------ awards & badges */}
      <div className="glass card">
        <h3 className="h3 flex items-center gap-2"><Icon name="trophy" size={17} /> MY ROMAONE AWARDS</h3>
        {awards.length === 0 ? (
          <p className="muted mt-2 text-sm">No Play Buttons unlocked yet. Earn Creator Points from LIVE gifts to unlock Bronze → Diamond awards automatically.</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {awards.map((a: any, i: number) => (
              <div key={i} className="award anim-pop" title={a.description || a.name || ''}>
                <Icon name="trophy" size={18} />
                <span className="text-[11px] font-bold uppercase">{a.name || a.code || a}</span>
              </div>
            ))}
          </div>
        )}
        <h3 className="h3 mt-4 flex items-center gap-2"><Icon name="shield" size={17} /> Badges</h3>
        {badges.length === 0 ? (
          <p className="muted mt-2 text-sm">No badges yet.</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {badges.map((b: any, i: number) => (
              <div key={i} className="award"><Icon name="shield" size={16} /><span className="text-[11px] font-bold uppercase">{b.name || b.code || b}</span></div>
            ))}
          </div>
        )}
      </div>

      {/* ------------------------------------------------ tabs */}
      <div className="tab-row">
        {([['posts', 'Posts', 'list'], ['videos', 'Videos', 'video'], ['highlights', 'Highlights', 'sparkles'], ['about', 'About', 'info']] as any[]).map(([k, label, ic]) => (
          <button key={k} className={`tab ${tab === k ? 'tab-active' : ''}`} onClick={() => setTab(k)}>
            <Icon name={ic} size={15} /> {label}
          </button>
        ))}
      </div>

      {!canView ? (
        <Empty icon="lock" title="This profile is private" text="Follow this account to see their posts and videos." />
      ) : tab === 'posts' ? (
        posts.length === 0 ? (
          <Empty icon="list" title="No posts yet" text={isMe ? 'Share your first post with the ROMAONE world.' : 'Nothing posted yet.'} action={isMe ? { label: 'Create Post', onClick: () => setComposerOpen(true) } : undefined} />
        ) : (
          <div className="flex flex-col gap-3">{posts.map((p) => <PostCard key={p.id} post={p} onChanged={postChanged} />)}</div>
        )
      ) : tab === 'videos' ? (
        videos.length === 0 ? (
          <Empty icon="video" title="No videos yet" text={isMe ? 'Upload a short video and show your talent.' : 'No videos uploaded.'} action={isMe ? { label: 'Open Videos', onClick: () => navigate('/videos') } : undefined} />
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {videos.map((v: any) => (
              <button key={v.id} className="relative overflow-hidden rounded-2xl" style={{ aspectRatio: '9/16', background: 'var(--bg3)' }} onClick={() => navigate('/videos')}>
                <video src={v.url || v.video_url} className="h-full w-full object-cover" muted playsInline />
                <span className="absolute bottom-2 left-2 chip text-[11px]"><Icon name="play" size={11} filled /> {fmtNum(Number(v.views || v.view_count || 0))}</span>
              </button>
            ))}
          </div>
        )
      ) : tab === 'highlights' ? (
        <div className="glass card">
          {highlights.length === 0 ? (
            <Empty icon="sparkles" title="No highlights yet" text="Story highlights you create will appear here." />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {highlights.map((h: any) => (
                <div key={h.id} className="flex flex-col gap-1">
                  <div className="story-ring rounded-full">
                    <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-full" style={{ background: 'var(--bg3)' }}>
                      {h.cover || h.cover_url ? <img src={h.cover || h.cover_url} alt="" className="h-full w-full object-cover" /> : <Icon name="sparkles" size={22} />}
                    </div>
                  </div>
                  <p className="truncate text-center text-xs font-semibold">{h.name}</p>
                </div>
              ))}
            </div>
          )}
          {isMe && (
            <p className="muted mt-3 text-xs">Open the story viewer and choose “Highlight” while viewing your own story to add it here.</p>
          )}
        </div>
      ) : (
        <div className="glass card">
          <div className="kv"><span className="muted">Full name</span><span>{fullName(u)}</span></div>
          <div className="kv"><span className="muted">Username</span><span>@{u.username}</span></div>
          <div className="kv"><span className="muted">Email</span><span>{isMe ? u.email || '—' : 'Private'}</span></div>
          <div className="kv"><span className="muted">Location</span><span>{u.location || '—'}</span></div>
          <div className="kv"><span className="muted">Joined</span><span>{u.created_at ? new Date(u.created_at).toLocaleString() : '—'}</span></div>
          <div className="kv"><span className="muted">Profile visibility</span><span>{(u.is_private || u.profile_private) ? 'Private' : 'Public'}</span></div>
          <div className="kv"><span className="muted">Creator points</span><span>{fmtNum(creatorPoints)}</span></div>
        </div>
      )}

      {isMe && data.user?.id && (
        <EditProfile
          open={editOpen}
          user={{ ...u, is_private: !!(u.is_private || u.profile_private) }}
          onClose={() => setEditOpen(false)}
          onSaved={(nu) => {
            patchUser?.(nu);
            setData((d: any) => ({ ...d, user: { ...d.user, ...nu } }));
            refresh?.().catch(() => {});
          }}
        />
      )}

      {composerOpen && (
        <PostComposer
          open={composerOpen}
          onClose={() => setComposerOpen(false)}
          onPosted={(p: any) => { if (p) { setPosts((l) => [p, ...l]); setTab('posts'); } }}
        />
      )}

      {storyUpload && (
        <StoryUpload
          open={storyUpload}
          onClose={() => setStoryUpload(false)}
          onPosted={() => load()}
        />
      )}

      {viewerUser && stories.length > 0 && (
        <StoryViewer
          groups={[{ user: u, user_id: pid, stories }]}
          startIndex={0}
          onClose={() => setViewerUser(null)}
        />
      )}

      {/* highlight modal kept for deep-link safety */}
      <Modal open={!!hlOpen} onClose={() => setHlOpen(null)} title="Create Highlight" maxWidth={420}>
        <div className="flex flex-col gap-3">
          <input className="input" placeholder="Highlight name" value={hlName} onChange={(e) => setHlName(e.target.value)} />
          <div className="flex justify-end gap-2">
            <button className="btn btn-ghost" onClick={() => setHlOpen(null)}>Cancel</button>
            <button className="btn btn-primary" disabled={!hlName.trim()} onClick={async () => {
              try {
                const ids = (hlOpen?.stories || []).map((s: any) => s.id);
                await api('/highlights', { method: 'POST', body: { name: hlName.trim(), story_ids: ids, cover: hlOpen?.cover } });
                notify('Highlight created');
                setHlOpen(null);
                setHlName('');
                load();
              } catch (e) { notify(errMsg(e), 'err'); }
            }}>Create</button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
