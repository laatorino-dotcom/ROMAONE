import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg, fmtNum, fullName, mediaKind, timeAgo, uploadFile } from '../lib/api';
import { useAuth, useRoute } from '../lib/store';
import { useNotify } from '../lib/notify';
import { Avatar, Empty, ErrorBox, Icon, Loading, Modal, Spinner } from '../components/ui';
import { useWs } from '../lib/ws';
import { PhotoEditor } from '../components/PhotoEditor';

const SUGGESTED = [
  { name: 'Roma Culture & History', description: 'Share traditions, language and stories from around the world.', emoji: '🌍' },
  { name: 'Music & Dance', description: 'Roma music, dance, artists and playlists.', emoji: '🎶' },
  { name: 'Creators & LIVE', description: 'Tips, collabs and LIVE announcements for ROMAONE creators.', emoji: '🎥' },
  { name: 'Travel & Community', description: 'Meet ROMAONE members in your city and around the globe.', emoji: '✈️' },
];

/* ---------------------------------------------------------------- List */
export function GroupsList() {
  const notify = useNotify();
  const { navigate } = useRoute();
  const { user } = useAuth();
  const [groups, setGroups] = useState<any[]>([]);
  const [mine, setMine] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async () => {
    setErr('');
    try {
      const [all, my]: any = await Promise.all([
        api.get('/groups?limit=30'),
        api.get('/groups?mine=1').catch(() => ({ groups: [] })),
      ]);
      setGroups(all.groups || all.items || []);
      setMine(my.groups || my.items || []);
    } catch (e) { setErr(errMsg(e)); } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(); }, [load]);
  useWs((m: any) => {
    if (m.type === 'group:created') setGroups((p) => [m.group, ...p.filter((g) => g.id !== m.group?.id)]);
  });

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return groups;
    return groups.filter((g) => (g.name || '').toLowerCase().includes(s) || (g.description || '').toLowerCase().includes(s));
  }, [groups, q]);

  const join = async (g: any) => {
    try {
      await api.post(`/groups/${g.id}/join`, {});
      notify(g.is_private ? 'Join request sent' : 'Joined group');
      load();
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  return (
    <div className="anim-rise">
      <div className="card" style={{ padding: 16, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <Icon name="group" size={22} />
          <h2 className="h2" style={{ margin: 0, flex: 1 }}>Groups</h2>
          <button className="btn btn-primary" onClick={() => setCreateOpen(true)}><Icon name="plus" size={16} /> Create Group</button>
        </div>
        <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search groups..." />
      </div>

      {mine.length > 0 && (
        <div className="card" style={{ padding: 14, marginBottom: 12 }}>
          <h3 className="h3" style={{ marginTop: 0 }}>My groups</h3>
          <div className="grid-2">
            {mine.map((g: any) => (
              <div key={g.id} className="list-row" style={{ cursor: 'pointer', padding: 8 }} onClick={() => navigate(`/groups/${g.id}`)}>
                <Avatar user={{ name: g.name, avatar: g.avatar || g.cover, username: g.name }} size={40} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700 }}>{g.name}</div>
                  <div className="muted" style={{ fontSize: '.78rem' }}>{g.members_count != null ? `${fmtNum(g.members_count)} members` : 'Member'}{g.my_role ? ` · ${g.my_role}` : ''}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {loading && <Loading label="Loading groups..." />}
      {err && <ErrorBox message={err} onRetry={load} />}

      {!loading && !err && (
        <>
          {filtered.length === 0 && (
            <Empty icon="group" title="No groups found" text="Create the first ROMAONE group for your community." />
          )}
          <div className="grid-2">
            {filtered.map((g: any) => {
              const joined = g.is_member || g.my_role || (g.membership && g.membership !== 'none');
              return (
                <div key={g.id} className="card" style={{ padding: 0, overflow: 'hidden' }}>
                  <div style={{ height: 92, background: g.cover ? `url(${g.cover}) center/cover` : 'linear-gradient(120deg, rgba(47,139,255,.35), rgba(0,229,141,.25))', cursor: 'pointer' }} onClick={() => navigate(`/groups/${g.id}`)} />
                  <div style={{ padding: '0 14px 14px' }}>
                    <div style={{ marginTop: -26, display: 'flex', alignItems: 'flex-end', gap: 10 }}>
                      <div style={{ border: '3px solid var(--panel)', borderRadius: 16, background: 'var(--panel)' }}>
                        <Avatar user={{ name: g.name, avatar: g.avatar, username: g.name }} size={52} />
                      </div>
                      <div style={{ flex: 1, minWidth: 0, paddingBottom: 4 }}>
                        <div style={{ fontWeight: 800, cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} onClick={() => navigate(`/groups/${g.id}`)}>{g.name}</div>
                        <div className="muted" style={{ fontSize: '.78rem' }}>
                          {g.is_private ? 'Private' : 'Public'} · {fmtNum(g.members_count ?? 0)} members
                        </div>
                      </div>
                    </div>
                    <p className="muted" style={{ fontSize: '.86rem', margin: '10px 0', minHeight: 38 }}>{g.description || 'No description.'}</p>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn btn-sm btn-ghost" style={{ flex: 1 }} onClick={() => navigate(`/groups/${g.id}`)}>Open</button>
                      {joined ? (
                        <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => navigate(`/groups/${g.id}`)}>Member</button>
                      ) : (
                        <button className="btn btn-sm btn-primary" style={{ flex: 1 }} onClick={() => join(g)}>Join</button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="card" style={{ padding: 14, marginTop: 12 }}>
            <h3 className="h3" style={{ marginTop: 0 }}>Popular topics to start</h3>
            <div className="grid-2">
              {SUGGESTED.map((s) => (
                <div key={s.name} className="list-row" style={{ padding: 8 }}>
                  <div style={{ width: 42, height: 42, borderRadius: 12, display: 'grid', placeItems: 'center', fontSize: 22, background: 'var(--panel-2)' }}>{s.emoji}</div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700 }}>{s.name}</div>
                    <div className="muted" style={{ fontSize: '.78rem' }}>{s.description}</div>
                  </div>
                  <button className="btn btn-sm btn-ghost" onClick={() => setCreateOpen(true)}>Create</button>
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {createOpen && <CreateGroupModal onClose={() => setCreateOpen(false)} onCreated={(g) => { setCreateOpen(false); load(); navigate(`/groups/${g.id}`); }} />}
    </div>
  );
}

function CreateGroupModal({ onClose, onCreated }: { onClose: () => void; onCreated: (g: any) => void }) {
  const notify = useNotify();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isPrivate, setIsPrivate] = useState(false);
  const [rules, setRules] = useState('');
  const [cover, setCover] = useState<string | null>(null);
  const [avatar, setAvatar] = useState<string | null>(null);
  const [uploading, setUploading] = useState('');
  const [busy, setBusy] = useState(false);

  const pick = async (file: File | null | undefined, setter: (u: string) => void, key: string) => {
    if (!file) return;
    setUploading(key);
    try { const u = await uploadFile(file); setter(u); } catch (e) { notify(errMsg(e), 'err'); } finally { setUploading(''); }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 3) return notify('Group name must be at least 3 characters', 'err');
    setBusy(true);
    try {
      const r: any = await api.post('/groups', { name: name.trim(), description: description.trim(), is_private: isPrivate, rules: rules.trim(), cover, avatar });
      notify('Group created');
      onCreated(r.group || r);
    } catch (e) { notify(errMsg(e), 'err'); } finally { setBusy(false); }
  };

  return (
    <Modal title="Create Group" onClose={onClose}>
      <form onSubmit={submit} style={{ display: 'grid', gap: 10 }}>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Group name" maxLength={80} />
        <textarea className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description" rows={2} />
        <textarea className="input" value={rules} onChange={(e) => setRules(e.target.value)} placeholder="Group rules (optional)" rows={2} />
        <div className="grid-2">
          <label className="btn btn-ghost" style={{ cursor: 'pointer' }}>
            {uploading === 'cover' ? <Spinner size={16} /> : <Icon name="image" size={16} />} Cover photo
            <input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0], setCover, 'cover')} />
          </label>
          <label className="btn btn-ghost" style={{ cursor: 'pointer' }}>
            {uploading === 'avatar' ? <Spinner size={16} /> : <Icon name="upload" size={16} />} Group photo
            <input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0], setAvatar, 'avatar')} />
          </label>
        </div>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} /> Private group (approval required to join)
        </label>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? <Spinner size={16} /> : 'Create'}</button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------------------------------------------------------- Group room */
export function GroupRoom({ id }: { id: number }) {
  const notify = useNotify();
  const { navigate } = useRoute();
  const { user } = useAuth();
  const [data, setData] = useState<any>(null);
  const [posts, setPosts] = useState<any[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<'posts' | 'members' | 'about'>('posts');
  const [content, setContent] = useState('');
  const [media, setMedia] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<string>('');
  const [posting, setPosting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [inviteQ, setInviteQ] = useState('');
  const [inviteRes, setInviteRes] = useState<any[]>([]);
  const [editor, setEditor] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setErr('');
    try {
      const r: any = await api.get(`/groups/${id}`);
      const g = r.group || r;
      setData(g);
      setPosts(r.posts || []);
      setMembers(r.members || []);
      setRequests(r.requests || r.pending_requests || []);
    } catch (e) { setErr(errMsg(e)); } finally { setLoading(false); }
  }, [id]);

  useEffect(() => { load(); }, [load]);
  useWs((m: any) => {
    if (!m || m.group_id !== id) return;
    if (m.type === 'group:post' || m.type === 'group:post:new') setPosts((p) => [m.post, ...p.filter((x) => x.id !== m.post?.id)]);
    if (m.type === 'group:post:deleted') setPosts((p) => p.filter((x) => x.id !== m.post_id));
    if (m.type === 'group:member-joined' || m.type === 'group:member') load();
  });

  const role = data?.my_role || (data?.owner_id === user?.id ? 'owner' : data?.is_member ? 'member' : null);
  const canModerate = role === 'owner' || role === 'admin' || role === 'moderator';
  const isOwner = role === 'owner' || data?.owner_id === user?.id;

  const join = async () => {
    try { const r: any = await api.post(`/groups/${id}/join`, {}); notify(r.status === 'pending' || r.pending ? 'Join request sent' : 'Joined group'); load(); }
    catch (e) { notify(errMsg(e), 'err'); }
  };
  const leave = async () => {
    if (!window.confirm('Leave this group?')) return;
    try { await api.post(`/groups/${id}/leave`, {}); notify('Left group'); load(); } catch (e) { notify(errMsg(e), 'err'); }
  };
  const removeGroup = async () => {
    if (!window.confirm('Delete this group permanently?')) return;
    try { await api.del(`/groups/${id}`); notify('Group deleted'); navigate('/groups'); } catch (e) { notify(errMsg(e), 'err'); }
  };

  const upload = async (file?: File | null) => {
    if (!file) return;
    setUploading(true);
    try { const u = await uploadFile(file); setMedia(u); setMediaType(mediaKind(file)); }
    catch (e) { notify(errMsg(e), 'err'); } finally { setUploading(false); }
  };

  const publish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() && !media) return;
    setPosting(true);
    try {
      const r: any = await api.post(`/groups/${id}/posts`, { content: content.trim(), media: media ? [{ url: media, type: mediaType || 'image' }] : [] });
      setContent(''); setMedia(null); setMediaType('');
      setPosts((p) => [r.post, ...p.filter((x) => x.id !== r.post?.id)]);
      notify('Posted to group');
    } catch (e) { notify(errMsg(e), 'err'); } finally { setPosting(false); }
  };

  const deletePost = async (pid: number) => {
    if (!window.confirm('Delete this post?')) return;
    try { await api.del(`/group-posts/${pid}`); setPosts((p) => p.filter((x) => x.id !== pid)); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const respond = async (uid: number, action: 'accept' | 'reject') => {
    try { await api.post(`/groups/${id}/requests/${uid}/respond`, { action }); setRequests((p) => p.filter((r) => (r.user?.id ?? r.user_id ?? r.id) !== uid)); load(); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const setRole = async (uid: number, newRole: string) => {
    try { await api.patch(`/groups/${id}/members/${uid}`, { role: newRole }); load(); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const removeMember = async (uid: number) => {
    if (!window.confirm('Remove this member?')) return;
    try { await api.post(`/groups/${id}/members/${uid}/remove`, {}); setMembers((p) => p.filter((m) => (m.user?.id ?? m.user_id ?? m.id) !== uid)); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const findUsers = async (term: string) => {
    setInviteQ(term);
    if (term.trim().length < 2) return setInviteRes([]);
    try { const r: any = await api.get(`/search?q=${encodeURIComponent(term)}&type=users&limit=8`); setInviteRes(r.users || []); } catch { setInviteRes([]); }
  };

  const invite = async (uid: number) => {
    try { await api.post(`/groups/${id}/invite`, { user_ids: [uid] }); notify('Invitation sent'); setInviteRes((p) => p.filter((u) => u.id !== uid)); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  if (loading) return <Loading label="Loading group..." />;
  if (err) return <ErrorBox message={err} onRetry={load} />;
  if (!data) return <Empty icon="group" title="Group not found" />;

  return (
    <div className="anim-rise">
      <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 12 }}>
        <div style={{ height: 170, background: data.cover ? `url(${data.cover}) center/cover` : 'linear-gradient(120deg, rgba(47,139,255,.4), rgba(0,229,141,.3))' }} />
        <div style={{ padding: '0 16px 16px' }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 12, marginTop: -32, flexWrap: 'wrap' }}>
            <div style={{ border: '3px solid var(--panel)', borderRadius: 18, background: 'var(--panel)' }}>
              <Avatar user={{ name: data.name, avatar: data.avatar, username: data.name }} size={72} />
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <h2 className="h2" style={{ margin: 0 }}>{data.name} {data.is_private ? <span className="badge">Private</span> : <span className="badge badge-green">Public</span>}</h2>
              <div className="muted" style={{ fontSize: '.86rem' }}>{fmtNum(data.members_count ?? members.length)} members · {data.posts_count != null ? `${fmtNum(data.posts_count)} posts` : ''}</div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {!role && <button className="btn btn-primary" onClick={join}>{data.is_private ? 'Request to Join' : 'Join Group'}</button>}
              {role && !isOwner && <button className="btn btn-ghost" onClick={leave}>Leave</button>}
              {isOwner && <button className="btn btn-danger" onClick={removeGroup}><Icon name="trash" size={16} /> Delete</button>}
            </div>
          </div>
        </div>
      </div>

      <div className="tab-row" style={{ marginBottom: 12 }}>
        <button className={`chip ${tab === 'posts' ? 'chip-active' : ''}`} onClick={() => setTab('posts')}>Posts</button>
        <button className={`chip ${tab === 'members' ? 'chip-active' : ''}`} onClick={() => setTab('members')}>Members ({members.length})</button>
        <button className={`chip ${tab === 'about' ? 'chip-active' : ''}`} onClick={() => setTab('about')}>About</button>
      </div>

      {tab === 'posts' && (
        <>
          {role && (
            <form className="card" onSubmit={publish} style={{ padding: 14, marginBottom: 12 }}>
              <textarea className="input" rows={3} value={content} onChange={(e) => setContent(e.target.value)} placeholder={`Write something in ${data.name}...`} />
              {media && (
                <div style={{ position: 'relative', marginTop: 10, width: 'fit-content' }}>
                  {mediaType === 'video' ? <video src={media} controls style={{ maxHeight: 220, borderRadius: 12 }} /> : <img src={media} alt="" style={{ maxHeight: 220, borderRadius: 12 }} />}
                  <button type="button" className="icon-btn" style={{ position: 'absolute', top: 6, right: 6, background: 'rgba(0,0,0,.55)' }} onClick={() => setMedia(null)}><Icon name="close" size={14} /></button>
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => fileRef.current?.click()} disabled={uploading}>
                  {uploading ? <Spinner size={16} /> : <Icon name="image" size={16} />} Photo / Video
                </button>
                <input ref={fileRef} type="file" hidden accept="image/*,video/*" onChange={(e) => upload(e.target.files?.[0])} />
                <span style={{ flex: 1 }} />
                <button className="btn btn-primary" disabled={posting || (!content.trim() && !media)}>{posting ? <Spinner size={16} /> : 'Post'}</button>
              </div>
            </form>
          )}
          {!role && (
            <div className="card" style={{ padding: 14, marginBottom: 12 }}>Join this group to post and comment.</div>
          )}
          {posts.length === 0 && <Empty icon="comment" title="No posts yet" text="Be the first to post in this group." />}
          {posts.map((p) => {
            const author = p.author || p.user;
            const ms = Array.isArray(p.media) ? p.media : (p.media_url ? [{ url: p.media_url, type: p.media_type }] : []);
            return (
              <div key={p.id} className="card" style={{ padding: 14, marginBottom: 10 }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <Avatar user={author} size={42} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 700 }}>{author ? (author.name || fullName(author) || author.username) : 'Member'}</div>
                    <div className="muted" style={{ fontSize: '.78rem' }}>{timeAgo(p.created_at)}</div>
                  </div>
                  {(isOwner || canModerate || p.user_id === user?.id) && (
                    <button className="icon-btn" title="Delete post" onClick={() => deletePost(p.id)}><Icon name="trash" size={16} /></button>
                  )}
                </div>
                {p.content && <p style={{ whiteSpace: 'pre-wrap', margin: '10px 0' }}>{p.content}</p>}
                {ms.map((m: any, idx: number) => (
                  <div key={idx} style={{ marginTop: 8 }}>{m.type === 'video' || m.type === 'video/mp4' ? <video controls src={m.url} style={{ width: '100%', borderRadius: 12 }} /> : <img src={m.url} alt="" style={{ width: '100%', borderRadius: 12, maxHeight: 480, objectFit: 'cover' }} />}</div>
                ))}
                {p.comments_count != null && <div className="muted" style={{ fontSize: '.8rem', marginTop: 8 }}>{fmtNum(p.comments_count)} comments</div>}
              </div>
            );
          })}
        </>
      )}

      {tab === 'members' && (
        <div className="card" style={{ padding: 14 }}>
          {canModerate && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>Invite people</div>
              <input className="input" value={inviteQ} onChange={(e) => findUsers(e.target.value)} placeholder="Search users to invite..." />
              {inviteRes.map((u) => (
                <div key={u.id} className="list-row" style={{ padding: 8 }}>
                  <Avatar user={u} size={38} />
                  <div style={{ flex: 1 }}><strong>{u.name || u.username}</strong> <span className="muted">@{u.username}</span></div>
                  <button className="btn btn-sm btn-primary" onClick={() => invite(u.id)}>Invite</button>
                </div>
              ))}
            </div>
          )}
          {canModerate && requests.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>Join requests ({requests.length})</div>
              {requests.map((r: any) => {
                const u = r.user || r;
                const uid = u.id ?? r.user_id;
                return (
                  <div key={uid} className="list-row" style={{ padding: 8 }}>
                    <Avatar user={u} size={38} />
                    <div style={{ flex: 1 }}><strong>{u.name || u.username}</strong></div>
                    <button className="btn btn-sm btn-green" onClick={() => respond(uid, 'accept')}>Accept</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => respond(uid, 'reject')}>Decline</button>
                  </div>
                );
              })}
            </div>
          )}
          {members.map((m: any) => {
            const u = m.user || m;
            const uid = u.id ?? m.user_id;
            const mrole = m.role || (u.id === data.owner_id ? 'owner' : 'member');
            return (
              <div key={uid} className="list-row" style={{ padding: 8 }}>
                <Avatar user={u} size={40} />
                <div style={{ flex: 1, cursor: 'pointer' }} onClick={() => navigate(`/profile/${uid}`)}>
                  <strong>{u.name || fullName(u) || u.username}</strong> <span className="muted">@{u.username}</span>
                </div>
                <span className={`badge ${mrole === 'owner' ? 'badge-blue' : mrole === 'member' ? '' : 'badge-red'}`}>{mrole}</span>
                {isOwner && uid !== user?.id && mrole !== 'owner' && (
                  <select className="input" style={{ width: 'auto', padding: '4px 8px' }} value={mrole} onChange={(e) => setRole(uid, e.target.value)}>
                    <option value="member">member</option>
                    <option value="moderator">moderator</option>
                    <option value="admin">admin</option>
                  </select>
                )}
                {canModerate && uid !== user?.id && mrole !== 'owner' && (
                  <button className="icon-btn" title="Remove member" onClick={() => removeMember(uid)}><Icon name="trash" size={15} /></button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {tab === 'about' && (
        <div className="card" style={{ padding: 14 }}>
          <h3 className="h3" style={{ marginTop: 0 }}>About {data.name}</h3>
          <p style={{ whiteSpace: 'pre-wrap' }}>{data.description || 'No description.'}</p>
          <div className="divider" />
          <h4 style={{ margin: '0 0 6px' }}>Group rules</h4>
          <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{data.rules || 'No rules set.'}</p>
          <div className="divider" />
          <div className="muted" style={{ fontSize: '.84rem' }}>Created {timeAgo(data.created_at)} · {data.is_private ? 'Private group' : 'Public group'}</div>
        </div>
      )}

      {editor && (
        <PhotoEditor open src={editor} aspect={1.6} title="Edit group post photo" onClose={() => setEditor(null)} onSaved={(url) => { setMedia(url); setMediaType('image'); setEditor(null); }} />
      )}
    </div>
  );
}

export default function Groups() {
  const { query } = useRoute();
  const id = Number(query.get('id') || 0);
  return id ? <GroupRoom id={id} /> : <GroupsList />;
}
