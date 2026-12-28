import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, timeAgo, uploadFile, mediaKind, fmtNum } from '../lib/api';
import { useAuth, useRoute } from '../lib/store';
import { useNotify } from '../lib/notify';
import { on } from '../lib/bus';
import { useWs } from '../lib/ws';
import { Avatar, Empty, ErrorBox, Icon, Loading, Modal, REACTIONS, Spinner } from '../components/ui';
import { StoriesBar, MusicPicker, MusicSticker, EMOJIS } from '../components/Stories';

/* ------------------------------------------------------------------ helpers */
function reactionEmoji(key: string) {
  return REACTIONS.find((r) => r.key === key)?.emoji || '👍';
}

function RichText({ text }: { text: string }) {
  const { navigate } = useRoute();
  const parts = String(text || '').split(/(#[A-Za-z0-9_\u0400-\u04FF]+|@[A-Za-z0-9_.]+)/g);
  return (
    <>
      {parts.map((part, i) => {
        if (/^#/.test(part)) {
          return (
            <button key={i} className="neon-link font-semibold" onClick={() => navigate(`/search?hashtag=${encodeURIComponent(part.slice(1))}`)}>
              {part}
            </button>
          );
        }
        if (/^@/.test(part)) {
          return (
            <button key={i} className="neon-link font-semibold" onClick={() => navigate(`/search?q=${encodeURIComponent(part.slice(1))}`)}>
              {part}
            </button>
          );
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </>
  );
}

/* ------------------------------------------------------------------ Comment row */
function CommentRow({ c, postId, onRefresh, reply, setReply }: { c: any; postId: number; onRefresh: () => void; reply: any; setReply: (c: any) => void }) {
  const { user } = useAuth();
  const { navigate } = useRoute();
  const notify = useNotify();
  const author = c.author || {};
  const isMine = c.is_mine ?? author.id === user?.id;

  const remove = async () => {
    try {
      await api(`/comments/${c.id}`, { method: 'DELETE' });
      onRefresh();
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  const react = async (type: string) => {
    try {
      await api(`/comments/${c.id}/react`, { method: 'POST', body: { type } });
      onRefresh();
    } catch (e) {
      /* reactions on comments may be unavailable */
    }
  };

  return (
    <div className="flex items-start gap-2">
      <button onClick={() => navigate(`/profile/${author.id}`)}>
        <Avatar user={author} size={32} />
      </button>
      <div className="min-w-0 flex-1">
        <div className="glass-2 rounded-2xl px-3 py-2">
          <div className="flex items-center gap-2">
            <button className="text-sm font-bold" onClick={() => navigate(`/profile/${author.id}`)}>
              {author.first_name} {author.last_name}
            </button>
            <span className="faint text-[11px]">{timeAgo(c.created_at)}</span>
          </div>
          <p className="whitespace-pre-wrap break-words text-sm">
            <RichText text={c.content || ''} />
          </p>
        </div>
        <div className="mt-1 flex items-center gap-3 pl-1 text-[11px]">
          <button className="muted hover:opacity-80" onClick={() => setReply(c)}>
            Reply
          </button>
          {REACTIONS.slice(0, 3).map((r) => (
            <button key={r.key} className="hover:opacity-80" title={r.label} onClick={() => react(r.key)}>
              {r.emoji}
            </button>
          ))}
          {isMine && (
            <button className="muted hover:opacity-80" onClick={remove}>
              Delete
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Post card */
export function PostCard({ post, onChanged, onRemoved }: { post: any; onChanged?: (p: any) => void; onRemoved?: (id: number) => void }) {
  const { user } = useAuth();
  const { navigate } = useRoute();
  const notify = useNotify();
  const [p, setP] = useState<any>(post);
  useEffect(() => setP(post), [post]);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [comments, setComments] = useState<any[]>([]);
  const [cLoading, setCLoading] = useState(false);
  const [cError, setCError] = useState<string | null>(null);
  const [cText, setCText] = useState('');
  const [replyTo, setReplyTo] = useState<any>(null);
  const [cSending, setCSending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState('');
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('');
  const [shareOpen, setShareOpen] = useState(false);
  const [shareText, setShareText] = useState('');
  const [busy, setBusy] = useState(false);
  const [imgOpen, setImgOpen] = useState<string | null>(null);

  const apply = (next: any) => {
    setP(next);
    onChanged?.(next);
  };

  const loadComments = useCallback(async () => {
    setCLoading(true);
    setCError(null);
    try {
      const r = await api(`/posts/${p.id}/comments`);
      setComments(r.comments || []);
    } catch (e) {
      setCError(errMsg(e));
    } finally {
      setCLoading(false);
    }
  }, [p.id]);

  useEffect(() => {
    if (commentsOpen) loadComments();
  }, [commentsOpen, loadComments]);

  const react = async (type: string) => {
    if (!user) return;
    setPickerOpen(false);
    try {
      const r = await api(`/posts/${p.id}/react`, { method: 'POST', body: { type } });
      if (r?.post) apply(r.post);
      else {
        const same = p.my_reaction === type;
        const counts = { ...(p.reactions || {}) };
        if (p.my_reaction) counts[p.my_reaction] = Math.max(0, (counts[p.my_reaction] || 0) - 1);
        if (!same) counts[type] = (counts[type] || 0) + 1;
        apply({
          ...p,
          my_reaction: same ? null : type,
          reactions: counts,
          reaction_total: Object.values(counts).reduce((a: number, b: any) => a + Number(b || 0), 0),
        });
      }
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  const save = async () => {
    try {
      const r = await api(`/posts/${p.id}/save`, { method: 'POST', body: {} });
      apply({ ...p, saved: !!r.saved });
      notify(r.saved ? 'Saved' : 'Removed from saved');
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  const shareToFeed = async () => {
    setBusy(true);
    try {
      await api('/posts', { method: 'POST', body: { content: shareText.trim(), shared_from_id: p.id, privacy: 'public' } });
      notify('Shared to your feed');
      setShareOpen(false);
      setShareText('');
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/search?post=${p.id}`);
      notify('Link copied');
    } catch {
      notify('Could not copy link', 'err');
    }
    setMenuOpen(false);
  };

  const remove = async () => {
    if (!window.confirm('Delete this post permanently?')) return;
    try {
      await api(`/posts/${p.id}`, { method: 'DELETE' });
      notify('Post deleted');
      onRemoved?.(p.id);
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  const saveEdit = async () => {
    setBusy(true);
    try {
      const r = await api(`/posts/${p.id}`, { method: 'PATCH', body: { content: editText } });
      if (r?.post) apply(r.post);
      setEditing(false);
      notify('Post updated');
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const sendComment = async () => {
    if (!cText.trim()) return;
    setCSending(true);
    try {
      const r = await api(`/posts/${p.id}/comments`, { method: 'POST', body: { content: cText.trim(), parent_id: replyTo?.id || null } });
      setCText('');
      setReplyTo(null);
      if (r?.comments) setComments(r.comments);
      else await loadComments();
      if (typeof r?.comment_count === 'number') apply({ ...p, comments_count: r.comment_count });
      else apply({ ...p, comments_count: (p.comments_count || 0) + 1 });
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setCSending(false);
    }
  };

  const report = async () => {
    if (!reportReason.trim()) return;
    setBusy(true);
    try {
      await api('/reports', { method: 'POST', body: { target_type: 'post', target_id: p.id, reason: reportReason.trim() } });
      notify('Report submitted. Thank you.');
      setReportOpen(false);
      setReportReason('');
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const author = p.author || {};
  const media: any[] = Array.isArray(p.media) ? p.media : [];
  const reactionEntries = Object.entries(p.reactions || {}).filter(([, v]) => Number(v) > 0);
  const myReaction = REACTIONS.find((r) => r.key === p.my_reaction);

  return (
    <article className="card anim-rise mb-3 p-3">
      {/* header */}
      <header className="flex items-start gap-2">
        <button onClick={() => navigate(`/profile/${author.id}`)}>
          <Avatar user={author} size={42} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2">
            <button className="truncate text-sm font-bold" onClick={() => navigate(`/profile/${author.id}`)}>
              {author.first_name} {author.last_name}
            </button>
            {!!author.is_verified && <span title="Verified" style={{ color: 'var(--blue)' }}><Icon name="check" size={13} /></span>}
          </div>
          <div className="muted flex flex-wrap items-center gap-x-2 text-[11px]">
            <span>@{author.username}</span>
            <span>·</span>
            <span>{timeAgo(p.created_at)}</span>
            {p.edited && <span>· edited</span>}
            <span>·</span>
            <span title={p.privacy}>
              <Icon name={p.privacy === 'only_me' ? 'lock' : p.privacy === 'public' ? 'globe' : 'users'} size={11} /> {String(p.privacy || 'public').replace('_', ' ')}
            </span>
            {p.group_id && (
              <>
                <span>·</span>
                <button className="neon-link" onClick={() => navigate(`/groups/${p.group_id}`)}>
                  group post
                </button>
              </>
            )}
          </div>
        </div>
        <div className="relative">
          <button className="icon-btn" onClick={() => setMenuOpen((v) => !v)} title="More">
            <Icon name="more" size={18} />
          </button>
          {menuOpen && (
            <div className="glass anim-pop absolute right-0 top-9 z-20 flex w-44 flex-col gap-1 rounded-xl p-1">
              {p.is_mine ? (
                <>
                  <button className="nav-item" onClick={() => { setEditText(p.content || ''); setEditing(true); setMenuOpen(false); }}>
                    <Icon name="edit" size={15} /> Edit post
                  </button>
                  <button className="nav-item" style={{ color: 'var(--red)' }} onClick={() => { setMenuOpen(false); remove(); }}>
                    <Icon name="trash" size={15} /> Delete post
                  </button>
                </>
              ) : (
                <button className="nav-item" style={{ color: 'var(--red)' }} onClick={() => { setReportOpen(true); setMenuOpen(false); }}>
                  <Icon name="flag" size={15} /> Report post
                </button>
              )}
              <button className="nav-item" onClick={copyLink}>
                <Icon name="share" size={15} /> Copy link
              </button>
            </div>
          )}
        </div>
      </header>

      {/* content */}
      {p.content && (
        <p className="mt-2 whitespace-pre-wrap break-words text-[15px] leading-relaxed">
          <RichText text={p.content} />
        </p>
      )}

      {p.location && (
        <p className="muted mt-1 flex items-center gap-1 text-xs">
          <Icon name="compass" size={12} /> {p.location}
        </p>
      )}
      {p.music && (
        <div className="mt-2 flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: 'var(--bg3)' }}>
          <Icon name="music" size={15} />
          <span className="truncate text-xs font-semibold">{p.music.title || p.music.name}</span>
          <span className="muted truncate text-xs">{p.music.artist}</span>
          {p.music.preview_url && <audio src={p.music.preview_url} controls className="ml-auto h-7 max-w-[140px]" />}
        </div>
      )}

      {/* media */}
      {media.length > 0 && (
        <div className={`mt-2 grid gap-1 ${media.length === 1 ? 'grid-cols-1' : media.length === 2 ? 'grid-cols-2' : 'grid-cols-2'}`}>
          {media.slice(0, 4).map((m: any, i: number) => {
            const url = typeof m === 'string' ? m : m.url;
            const kind = typeof m === 'string' ? mediaKind(m) : m.type || mediaKind(url);
            return kind === 'video' ? (
              <video key={i} src={url} controls playsInline className="post-media w-full" />
            ) : (
              <button key={i} onClick={() => setImgOpen(url)} className="overflow-hidden rounded-xl">
                <img src={url} alt="" className="post-media w-full object-cover" />
              </button>
            );
          })}
        </div>
      )}

      {/* shared from */}
      {p.shared_from && (
        <div className="glass-2 mt-2 rounded-xl p-3">
          <div className="flex items-center gap-2">
            <Avatar user={p.shared_from.author} size={28} />
            <span className="text-xs font-bold">
              {p.shared_from.author?.first_name} {p.shared_from.author?.last_name}
            </span>
            <span className="faint text-[11px]">{timeAgo(p.shared_from.created_at)}</span>
          </div>
          {p.shared_from.content && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{p.shared_from.content}</p>}
          {(p.shared_from.media || []).slice(0, 2).map((m: any, i: number) => (
            <img key={i} src={typeof m === 'string' ? m : m.url} alt="" className="mt-1 max-h-72 w-full rounded-lg object-cover" />
          ))}
        </div>
      )}

      {/* stats */}
      {(p.reaction_total > 0 || p.comments_count > 0 || p.shares > 0) && (
        <div className="mt-2 flex items-center justify-between text-xs">
          <div className="flex items-center gap-1">
            {reactionEntries.slice(0, 4).map(([k, v]) => (
              <span key={k} className="flex items-center" title={`${v} ${k}`}>
                {reactionEmoji(k)}
              </span>
            ))}
            {p.reaction_total > 0 && <span className="muted ml-1">{fmtNum(p.reaction_total)}</span>}
          </div>
          <div className="muted flex items-center gap-3">
            {p.comments_count > 0 && <button onClick={() => setCommentsOpen(true)}>{p.comments_count} comments</button>}
            {p.shares > 0 && <span>{p.shares} shares</span>}
          </div>
        </div>
      )}

      <div className="divider" />

      {/* actions */}
      <div className="flex items-center justify-between gap-1">
        <div className="relative flex-1">
          <button
            className="btn btn-ghost btn-sm w-full"
            style={{ color: myReaction ? 'var(--cyan)' : undefined }}
            onClick={() => (p.my_reaction ? react(p.my_reaction) : react('like'))}
            onMouseEnter={() => setPickerOpen(true)}
            onMouseLeave={() => setTimeout(() => setPickerOpen(false), 900)}
          >
            {myReaction ? <span>{myReaction.emoji}</span> : <Icon name="heart" size={17} />}
            <span className="hidden sm:inline">{myReaction ? myReaction.label : 'Like'}</span>
          </button>
          {pickerOpen && (
            <div className="glass anim-pop absolute bottom-10 left-0 z-20 flex gap-1 rounded-full px-2 py-1" onMouseEnter={() => setPickerOpen(true)} onMouseLeave={() => setPickerOpen(false)}>
              {REACTIONS.map((r) => (
                <button key={r.key} className="text-xl transition-transform hover:scale-125" title={r.label} onClick={() => react(r.key)}>
                  {r.emoji}
                </button>
              ))}
            </div>
          )}
        </div>
        <button className="btn btn-ghost btn-sm flex-1" onClick={() => setCommentsOpen((v) => !v)}>
          <Icon name="comment" size={17} />
          <span className="hidden sm:inline">Comment</span>
        </button>
        <button className="btn btn-ghost btn-sm flex-1" onClick={() => setShareOpen(true)}>
          <Icon name="share" size={17} />
          <span className="hidden sm:inline">Share</span>
        </button>
        <button className={`btn btn-ghost btn-sm flex-1 ${p.saved ? 'text-[color:var(--green)]' : ''}`} onClick={save}>
          <Icon name="bookmark" size={17} filled={!!p.saved} />
          <span className="hidden sm:inline">{p.saved ? 'Saved' : 'Save'}</span>
        </button>
      </div>

      {/* comments */}
      {commentsOpen && (
        <div className="mt-2 flex flex-col gap-3">
          <div className="divider" />
          {cLoading ? (
            <div className="flex justify-center py-3"><Spinner size={18} /></div>
          ) : cError ? (
            <ErrorBox message={cError} onRetry={loadComments} />
          ) : comments.length === 0 ? (
            <p className="muted text-center text-xs">No comments yet. Be the first to comment.</p>
          ) : (
            <div className="flex max-h-80 flex-col gap-3 overflow-y-auto pr-1">
              {comments.map((c) => (
                <CommentRow key={c.id} c={c} postId={p.id} onRefresh={loadComments} reply={replyTo} setReply={setReplyTo} />
              ))}
            </div>
          )}
          {replyTo && (
            <div className="muted flex items-center gap-2 text-xs">
              Replying to @{replyTo.author?.username}
              <button className="neon-link" onClick={() => setReplyTo(null)}>Cancel</button>
            </div>
          )}
          <div className="flex items-center gap-2">
            <Avatar user={user} size={30} />
            <input
              className="input flex-1"
              placeholder="Write a comment..."
              value={cText}
              onChange={(e) => setCText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendComment();
                }
              }}
            />
            <button className="btn btn-primary btn-sm" disabled={cSending || !cText.trim()} onClick={sendComment}>
              {cSending ? <Spinner size={14} /> : <Icon name="send" size={15} />}
            </button>
          </div>
        </div>
      )}

      {/* modals */}
      <Modal open={editing} onClose={() => setEditing(false)} title="Edit post">
        <div className="flex flex-col gap-3">
          <textarea className="input" rows={4} value={editText} onChange={(e) => setEditText(e.target.value)} />
          <div className="flex justify-end gap-2">
            <button className="btn btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
            <button className="btn btn-primary" disabled={busy || !editText.trim()} onClick={saveEdit}>
              {busy ? <Spinner size={15} /> : <Icon name="check" size={15} />} Save changes
            </button>
          </div>
        </div>
      </Modal>

      <Modal open={reportOpen} onClose={() => setReportOpen(false)} title="Report post">
        <div className="flex flex-col gap-3">
          <p className="muted text-sm">Tell us what is wrong with this post. Our moderators will review it.</p>
          <textarea className="input" rows={3} placeholder="Reason..." value={reportReason} onChange={(e) => setReportReason(e.target.value)} />
          <div className="flex justify-end gap-2">
            <button className="btn btn-ghost" onClick={() => setReportOpen(false)}>Cancel</button>
            <button className="btn btn-danger" disabled={busy || !reportReason.trim()} onClick={report}>
              Submit report
            </button>
          </div>
        </div>
      </Modal>

      <Modal open={shareOpen} onClose={() => setShareOpen(false)} title="Share post">
        <div className="flex flex-col gap-3">
          <textarea className="input" rows={2} placeholder="Say something about this post (optional)..." value={shareText} onChange={(e) => setShareText(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            <button className="btn btn-ghost" onClick={copyLink}>
              <Icon name="share" size={15} /> Copy link
            </button>
            <button className="btn btn-primary" disabled={busy} onClick={shareToFeed}>
              {busy ? <Spinner size={15} /> : <Icon name="share" size={15} />} Share to feed
            </button>
          </div>
        </div>
      </Modal>

      <Modal open={!!imgOpen} onClose={() => setImgOpen(null)} title="Photo" wide>
        {imgOpen && <img src={imgOpen} alt="" className="max-h-[75dvh] w-full rounded-xl object-contain" />}
      </Modal>
    </article>
  );
}

/* ------------------------------------------------------------------ Composer */
export function Composer({ open, onClose, groupId, onPosted }: { open: boolean; onClose: () => void; groupId?: number; onPosted: (p: any) => void }) {
  const { user } = useAuth();
  const notify = useNotify();
  const [text, setText] = useState('');
  const [media, setMedia] = useState<any[]>([]);
  const [uploading, setUploading] = useState(false);
  const [privacy, setPrivacy] = useState('public');
  const [location, setLocation] = useState('');
  const [music, setMusic] = useState<any>(null);
  const [musicOpen, setMusicOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [tagOpen, setTagOpen] = useState(false);
  const [tagQ, setTagQ] = useState('');
  const [tagResults, setTagResults] = useState<any[]>([]);
  const [tagged, setTagged] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setText('');
      setMedia([]);
      setPrivacy('public');
      setLocation('');
      setMusic(null);
      setTagged([]);
      setErr(null);
      setEmojiOpen(false);
      setMusicOpen(false);
      setTagOpen(false);
    }
  }, [open]);

  useEffect(() => {
    if (tagQ.trim().length < 1) {
      setTagResults([]);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const r = await api(`/search?q=${encodeURIComponent(tagQ.trim())}`);
        setTagResults((r.users || []).filter((u: any) => u.id !== user?.id).slice(0, 6));
      } catch {
        setTagResults([]);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [tagQ, user?.id]);

  const pickFiles = async (files: FileList | null) => {
    if (!files || !files.length) return;
    setErr(null);
    setUploading(true);
    try {
      const added: any[] = [];
      for (const f of Array.from(files).slice(0, 6)) {
        const up = await uploadFile(f);
        added.push({ url: up.url, type: mediaKind(up.url) === 'video' ? 'video' : 'image' });
      }
      setMedia((m) => [...m, ...added]);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const submit = async () => {
    if (!text.trim() && media.length === 0) {
      setErr('Write something or add a photo/video.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const hashtags = Array.from(new Set((text.match(/#[A-Za-z0-9_\u0400-\u04FF]+/g) || []).map((h) => h.slice(1).toLowerCase())));
      const body: any = {
        content: text.trim(),
        media,
        privacy: groupId ? 'group' : privacy,
        location: location.trim() || null,
        music: music ? { id: music.id, title: music.title || music.name, artist: music.artist, cover_url: music.cover_url, preview_url: music.preview_url, external_url: music.external_url } : null,
        tagged: tagged.map((t) => t.id),
        hashtags,
      };
      if (groupId) body.group_id = groupId;
      const r = await api('/posts', { method: 'POST', body });
      notify('Post published');
      onPosted(r?.post || null);
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Create Post" maxWidth={620}>
      <div className="flex flex-col gap-3">
        {err && <div className="text-sm" style={{ color: 'var(--red)' }}>{err}</div>}
        <div className="flex items-start gap-2">
          <Avatar user={user} size={40} />
          <div className="min-w-0 flex-1">
            <textarea
              className="input"
              rows={4}
              placeholder={`What's on your mind, ${user?.first_name || ''}?`}
              value={text}
              onChange={(e) => setText(e.target.value)}
              autoFocus
            />
            <div className="faint mt-1 text-[11px]">Use #hashtags and @mentions to reach more people.</div>
          </div>
        </div>

        {media.length > 0 && (
          <div className="grid grid-cols-3 gap-2">
            {media.map((m, i) => (
              <div key={i} className="relative overflow-hidden rounded-xl">
                {m.type === 'video' ? <video src={m.url} className="h-24 w-full object-cover" /> : <img src={m.url} alt="" className="h-24 w-full object-cover" />}
                <button className="icon-btn absolute right-1 top-1 bg-black/60" onClick={() => setMedia(media.filter((_, idx) => idx !== i))} title="Remove">
                  <Icon name="close" size={13} />
                </button>
              </div>
            ))}
          </div>
        )}

        {music && (
          <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: 'var(--bg3)' }}>
            <Icon name="music" size={15} />
            <span className="truncate text-xs font-semibold">{music.title || music.name}</span>
            <span className="muted truncate text-xs">{music.artist}</span>
            <button className="icon-btn ml-auto" onClick={() => setMusic(null)} title="Remove music"><Icon name="close" size={14} /></button>
          </div>
        )}

        {musicOpen && (
          <div className="glass rounded-xl p-3">
            <MusicPicker value={music} onChange={setMusic} onClose={() => setMusicOpen(false)} />
          </div>
        )}

        {emojiOpen && (
          <div className="anim-pop flex flex-wrap gap-1 rounded-xl p-2" style={{ background: 'var(--bg3)' }}>
            {EMOJIS.map((e) => (
              <button key={e} className="text-xl" onClick={() => setText((t) => t + e)}>{e}</button>
            ))}
          </div>
        )}

        {tagOpen && (
          <div className="glass-2 rounded-xl p-2">
            <input className="input" placeholder="Search friends to tag..." value={tagQ} onChange={(e) => setTagQ(e.target.value)} autoFocus />
            {tagResults.length > 0 && (
              <div className="mt-1 flex max-h-40 flex-col gap-1 overflow-y-auto">
                {tagResults.map((u) => (
                  <button
                    key={u.id}
                    className="list-row"
                    onClick={() => {
                      if (!tagged.some((t) => t.id === u.id)) setTagged([...tagged, u]);
                      setTagQ('');
                      setTagResults([]);
                    }}
                  >
                    <Avatar user={u} size={26} />
                    <span className="text-sm">{u.first_name} {u.last_name} <span className="muted">@{u.username}</span></span>
                  </button>
                ))}
              </div>
            )}
            {tagged.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {tagged.map((u) => (
                  <button key={u.id} className="chip chip-active" onClick={() => setTagged(tagged.filter((t) => t.id !== u.id))}>
                    @{u.username} <Icon name="close" size={12} />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1">
          <button className="chip" onClick={() => fileRef.current?.click()} disabled={uploading}>
            {uploading ? <Spinner size={13} /> : <Icon name="image" size={14} />} Photos / Video
          </button>
          <button className={`chip ${musicOpen || music ? 'chip-active' : ''}`} onClick={() => setMusicOpen((v) => !v)}>
            <Icon name="music" size={14} /> Music
          </button>
          <button className={`chip ${emojiOpen ? 'chip-active' : ''}`} onClick={() => setEmojiOpen((v) => !v)}>
            😀 Emojis
          </button>
          <button className={`chip ${tagOpen || tagged.length ? 'chip-active' : ''}`} onClick={() => setTagOpen((v) => !v)}>
            <Icon name="users" size={14} /> Tag friends
          </button>
        </div>
        <input ref={fileRef} type="file" accept="image/*,video/*" multiple className="hidden" onChange={(e) => pickFiles(e.target.files)} />

        <div className="grid-2">
          <input className="input" placeholder="Add location (optional)" value={location} onChange={(e) => setLocation(e.target.value)} />
          {!groupId && (
            <select className="input" value={privacy} onChange={(e) => setPrivacy(e.target.value)}>
              <option value="public">Public</option>
              <option value="friends">Friends</option>
              <option value="followers">Followers</option>
              <option value="only_me">Only Me</option>
            </select>
          )}
        </div>

        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || uploading} onClick={submit}>
            {busy ? <Spinner size={15} /> : <Icon name="send" size={15} />} Publish
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ Right rail */
function RightRail() {
  const { navigate } = useRoute();
  const [people, setPeople] = useState<any[]>([]);
  const [streams, setStreams] = useState<any[]>([]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        let r: any;
        try {
          r = await api('/users/suggestions');
        } catch {
          r = await api('/suggestions');
        }
        if (alive) setPeople((r?.users || r?.suggestions || []).slice(0, 5));
      } catch {
        /* optional */
      }
      try {
        const l = await api('/live');
        if (alive) setStreams((l?.streams || l?.live || []).slice(0, 4));
      } catch {
        /* optional */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  return (
    <aside className="hidden w-[300px] flex-none flex-col gap-3 xl:flex">
      <div className="glass p-3">
        <h3 className="h3 mb-2 flex items-center gap-2"><Icon name="live" size={16} /> LIVE now</h3>
        {streams.length === 0 ? (
          <p className="muted text-xs">No one is LIVE right now.</p>
        ) : (
          streams.map((s) => (
            <button key={s.id} className="list-row w-full text-left" onClick={() => navigate(`/live/${s.id}`)}>
              <Avatar user={s.host || s.author} size={34} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{s.title || 'LIVE'}</span>
                <span className="muted block truncate text-[11px]">{s.host?.username || s.author?.username}</span>
              </span>
              <span className="live-dot" />
            </button>
          ))
        )}
      </div>
      <div className="glass p-3">
        <h3 className="h3 mb-2 flex items-center gap-2"><Icon name="users" size={16} /> Suggested people</h3>
        {people.length === 0 ? (
          <p className="muted text-xs">No suggestions right now.</p>
        ) : (
          people.map((u) => (
            <button key={u.id} className="list-row w-full text-left" onClick={() => navigate(`/profile/${u.id}`)}>
              <Avatar user={u} size={34} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{u.first_name} {u.last_name}</span>
                <span className="muted block truncate text-[11px]">@{u.username}</span>
              </span>
              <Icon name="chevron-right" size={14} />
            </button>
          ))
        )}
      </div>
      <p className="faint px-2 text-[11px]">ROMAONE · One People. One World. One Network.</p>
    </aside>
  );
}

/* ------------------------------------------------------------------ Feed page */
const TABS = [
  { key: 'recommended', label: 'Recommended' },
  { key: 'following', label: 'Following' },
  { key: 'friends', label: 'Friends' },
  { key: 'popular', label: 'Popular' },
  { key: 'recent', label: 'Recent' },
  { key: 'saved', label: 'Saved' },
];

export default function Feed() {
  const { user } = useAuth();
  const { query, navigate } = useRoute();
  const notify = useNotify();
  const [tab, setTab] = useState('recommended');
  const [posts, setPosts] = useState<any[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const hashtag = query.get('hashtag');

  const load = useCallback(
    async (reset: boolean) => {
      if (reset) {
        setLoading(true);
        setErr(null);
      } else setMore(true);
      try {
        let r: any;
        if (tab === 'saved') {
          r = await api('/saved');
        } else if (hashtag) {
          r = await api(`/posts?hashtag=${encodeURIComponent(hashtag)}&limit=20${!reset && cursor ? `&cursor=${cursor}` : ''}`);
        } else {
          r = await api(`/posts?category=${tab}&limit=20${!reset && cursor ? `&cursor=${cursor}` : ''}`);
        }
        const list: any[] = r.posts || [];
        setPosts((prev) => (reset ? list : [...prev, ...list]));
        setCursor(r.next_cursor ?? null);
      } catch (e) {
        if (reset) setErr(errMsg(e));
        else notify(errMsg(e), 'err');
      } finally {
        setLoading(false);
        setMore(false);
      }
    },
    [tab, hashtag, cursor, notify]
  );

  useEffect(() => {
    load(true);
  }, [tab, hashtag]);

  useEffect(() => {
    const off = on('compose', () => setComposing(true));
    const off2 = on('feed-refresh', () => load(true));
    return () => {
      off();
      off2();
    };
  }, [load]);

  const loadMore = useCallback(() => {
    if (cursor && !more && !loading) load(false);
  }, [cursor, more, loading, load]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) loadMore();
    }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore]);

  useWs((ev) => {
    if (ev?.type === 'post:new' && tab === 'recent' && !hashtag) {
      load(true);
    }
  });

  return (
    <div className="flex gap-4">
      <div className="min-w-0 flex-1">
        <StoriesBar />

        {hashtag && (
          <div className="glass mb-3 flex items-center justify-between gap-2 p-3">
            <h2 className="h2 flex items-center gap-2"><Icon name="search" size={18} /> #{hashtag}</h2>
            <button className="btn btn-sm btn-ghost" onClick={() => navigate('/')}>Clear</button>
          </div>
        )}

        {/* Composer trigger */}
        {!hashtag && (
          <div className="glass mb-3 flex items-center gap-2 p-3">
            <Avatar user={user} size={40} />
            <button className="input flex-1 text-left" onClick={() => setComposing(true)}>
              What's on your mind, {user?.first_name || 'friend'}?
            </button>
            <button className="icon-btn" title="Add photo" onClick={() => setComposing(true)}>
              <Icon name="image" size={19} />
            </button>
          </div>
        )}

        {/* tabs */}
        {!hashtag && (
          <div className="tab-row mb-3">
            {TABS.map((t) => (
              <button key={t.key} className={`chip ${tab === t.key ? 'chip-active' : ''}`} onClick={() => { setTab(t.key); setCursor(null); }}>
                {t.label}
              </button>
            ))}
          </div>
        )}

        {loading ? (
          <Loading label="Loading feed..." />
        ) : err ? (
          <ErrorBox message={err} onRetry={() => load(true)} />
        ) : posts.length === 0 ? (
          <Empty
            icon="sparkles"
            title="Nothing here yet"
            text={tab === 'saved' ? 'Save posts to find them here.' : 'Follow people or create the first post to fill your feed.'}
            action={tab === 'saved' ? undefined : { label: 'Create Post', onClick: () => setComposing(true) }}
          />
        ) : (
          <>
            {posts.map((p) => (
              <PostCard
                key={p.id}
                post={p}
                onChanged={(np) => setPosts((list) => list.map((x) => (x.id === np.id ? { ...x, ...np } : x)))}
                onRemoved={(id) => setPosts((list) => list.filter((x) => x.id !== id))}
              />
            ))}
            <div ref={sentinel} />
            {more && (
              <div className="flex justify-center py-4"><Spinner size={20} /></div>
            )}
            {!cursor && posts.length > 0 && <p className="faint py-4 text-center text-xs">You have reached the end.</p>}
          </>
        )}
      </div>

      <RightRail />

      <Composer
        open={composing}
        onClose={() => setComposing(false)}
        onPosted={(np) => {
          if (np) setPosts((list) => [np, ...list]);
          else load(true);
        }}
      />
    </div>
  );
}
