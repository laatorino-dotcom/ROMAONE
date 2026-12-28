import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, uploadFile, mediaKind, timeAgo } from '../lib/api';
import { useAuth, useRoute } from '../lib/store';
import { useNotify } from '../lib/notify';
import { Avatar, Icon, Modal, REACTIONS, Spinner } from './ui';

export const EMOJIS = ['😀', '😂', '❤️', '🔥', '✨', '🎉', '👑', '🌍', '👍', '🥳', '😍', '🙌', '😎', '💙', '💚', '❤️‍🔥'];

function trackTitle(t: any) {
  return t?.title || t?.name || 'Unknown title';
}
function trackArtist(t: any) {
  return t?.artist || t?.artist_name || t?.author || 'Unknown artist';
}
function trackCover(t: any) {
  return t?.cover_url || t?.album_cover || t?.cover || t?.image || null;
}

/* ------------------------------------------------------------------ Music picker */
export function MusicPicker({
  value,
  onChange,
  onClose,
}: {
  value: any;
  onChange: (t: any) => void;
  onClose?: () => void;
}) {
  const notify = useNotify();
  const [q, setQ] = useState('');
  const [tracks, setTracks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [favOnly, setFavOnly] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr(null);
    const t = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (q.trim()) params.set('q', q.trim());
        if (favOnly) params.set('favorites', '1');
        params.set('limit', '30');
        const r = await api(`/music?${params.toString()}`);
        if (!alive) return;
        setTracks(r.tracks || []);
        setNote(r.provider_note || null);
      } catch (e) {
        if (alive) setErr(errMsg(e));
      } finally {
        if (alive) setLoading(false);
      }
    }, 220);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q, favOnly, refresh]);

  const fav = async (t: any) => {
    try {
      const r = await api(`/music/${t.id}/favorite`, { method: 'POST', body: {} });
      notify(r.favorite ? 'Added to favorites' : 'Removed from favorites');
      setRefresh((n) => n + 1);
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <input className="input" placeholder="Search songs, artists, albums..." value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={`btn btn-sm ${favOnly ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setFavOnly((f) => !f)} title="Favorites">
          <Icon name="star" size={15} filled={favOnly} /> Favorites
        </button>
      </div>
      {note && <p className="faint text-xs">{note}</p>}
      {loading ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : err ? (
        <div className="text-sm" style={{ color: 'var(--red)' }}>
          {err}
        </div>
      ) : tracks.length === 0 ? (
        <p className="muted text-sm">No tracks found. Try another search.</p>
      ) : (
        <div className="flex max-h-[46vh] flex-col gap-1 overflow-y-auto pr-1">
          {tracks.map((t) => (
            <div key={t.id} className={`list-row ${value?.id === t.id ? 'ring-1' : ''}`} style={value?.id === t.id ? { boxShadow: '0 0 0 1px var(--blue)' } : undefined}>
              {trackCover(t) ? (
                <img src={trackCover(t)} alt="" className="h-11 w-11 rounded-lg object-cover" />
              ) : (
                <span className="flex h-11 w-11 items-center justify-center rounded-lg" style={{ background: 'var(--bg3)' }}>
                  <Icon name="music" size={18} />
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{trackTitle(t)}</span>
                <span className="muted block truncate text-xs">{trackArtist(t)}{t.album ? ` · ${t.album}` : ''}</span>
              </span>
              {t.preview_url && (
                <button className="icon-btn" title="Preview" onClick={() => setPreview(preview?.id === t.id ? null : t)}>
                  <Icon name={preview?.id === t.id ? 'pause' : 'play'} size={16} />
                </button>
              )}
              <button className="icon-btn" title="Favorite" onClick={() => fav(t)}>
                <Icon name="star" size={16} filled={!!t.is_favorite} />
              </button>
              <button
                className="btn btn-sm btn-primary"
                onClick={() => {
                  onChange(t);
                  onClose?.();
                }}
              >
                Use
              </button>
            </div>
          ))}
        </div>
      )}
      {preview?.preview_url && <audio src={preview.preview_url} autoPlay controls className="w-full" />}
      {preview && !preview.preview_url && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="muted">No licensed preview available.</span>
          {preview.external_url && (
            <a className="neon-link text-xs" href={preview.external_url} target="_blank" rel="noreferrer">
              Open in music service
            </a>
          )}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Music sticker */
export function MusicSticker({ music, scale = 1, className = '', editable = false, onMove }: { music: any; scale?: number; className?: string; editable?: boolean; onMove?: (x: number, y: number) => void }) {
  if (!music) return null;
  const x = typeof music.x === 'number' ? music.x : 50;
  const y = typeof music.y === 'number' ? music.y : 76;
  return (
    <div
      className={`music-sticker ${className}`}
      style={{
        position: 'absolute',
        left: `${x}%`,
        top: `${y}%`,
        transform: `translate(-50%, -50%) scale(${scale})`,
        cursor: editable ? 'grab' : 'default',
        pointerEvents: editable ? 'auto' : 'none',
      }}
      onPointerDown={(e) => {
        if (!editable || !onMove) return;
        const host = (e.currentTarget as HTMLElement).parentElement;
        if (!host) return;
        const rect = host.getBoundingClientRect();
        const move = (ev: PointerEvent) => {
          const px = Math.min(92, Math.max(8, ((ev.clientX - rect.left) / rect.width) * 100));
          const py = Math.min(92, Math.max(8, ((ev.clientY - rect.top) / rect.height) * 100));
          onMove(Math.round(px), Math.round(py));
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
    >
      {trackCover(music) && <img src={trackCover(music)} alt="" className="h-10 w-10 rounded-lg object-cover" />}
      <span className="min-w-0">
        <span className="block max-w-[150px] truncate text-xs font-bold">{trackTitle(music)}</span>
        <span className="block max-w-[150px] truncate text-[10px] opacity-80">{trackArtist(music)}</span>
      </span>
      <Icon name="music" size={14} />
    </div>
  );
}

/* ------------------------------------------------------------------ Story viewer */
function StoryViewer({
  groups,
  startGi,
  startSi,
  onClose,
  onChanged,
}: {
  groups: any[];
  startGi: number;
  startSi: number;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const { navigate } = useRoute();
  const notify = useNotify();
  const [gi, setGi] = useState(startGi);
  const [si, setSi] = useState(startSi);
  const [detail, setDetail] = useState<any>(null);
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [reactOpen, setReactOpen] = useState(false);

  const group = groups[gi];
  const story = group?.stories?.[si];

  const next = useCallback(() => {
    const curGroup = groups[gi];
    if (curGroup && si + 1 < curGroup.stories.length) setSi(si + 1);
    else if (gi + 1 < groups.length) {
      setGi(gi + 1);
      setSi(0);
    } else onClose();
  }, [gi, si, groups, onClose]);

  const prev = () => {
    if (si > 0) setSi(si - 1);
    else if (gi > 0) {
      const pg = groups[gi - 1];
      setGi(gi - 1);
      setSi(Math.max(0, (pg?.stories?.length || 1) - 1));
    }
  };

  useEffect(() => {
    if (!story) return;
    setDetail(null);
    api(`/stories/${story.id}/view`, { method: 'POST', body: {} }).catch(() => {});
    api(`/stories/${story.id}`)
      .then((r) => setDetail(r))
      .catch(() => {});
    const dur = story.media_type === 'video' ? 12000 : 7000;
    const t = setTimeout(next, dur);
    return () => clearTimeout(t);
  }, [story?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') next();
      if (e.key === 'ArrowLeft') prev();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [next, onClose]);

  if (!story) return null;
  const isMine = story.user_id === user?.id;
  const viewers = detail?.viewers;

  const sendReply = async () => {
    if (!reply.trim()) return;
    setSending(true);
    try {
      const r = await api(`/stories/${story.id}/reply`, { method: 'POST', body: { content: reply.trim() } });
      setReply('');
      notify('Reply sent');
      if (r?.conversation_id) navigate(`/messages/${r.conversation_id}`);
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setSending(false);
    }
  };

  const react = async (key: string) => {
    try {
      await api(`/stories/${story.id}/react`, { method: 'POST', body: { type: key } });
      setReactOpen(false);
      notify('Reaction sent');
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  const remove = async () => {
    try {
      await api(`/stories/${story.id}`, { method: 'DELETE' });
      notify('Story deleted');
      onChanged();
      next();
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-2" onClick={onClose}>
      <div className="relative flex h-full max-h-[92dvh] w-full max-w-[440px] flex-col overflow-hidden rounded-2xl" style={{ background: '#05070f', boxShadow: '0 0 60px rgba(47,139,255,.35)' }} onClick={(e) => e.stopPropagation()}>
        {/* progress */}
        <div className="absolute left-0 right-0 top-0 z-20 flex gap-1 p-2">
          {group.stories.map((s: any, i: number) => (
            <span key={s.id} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/25">
              <span className="block h-full bg-white" style={{ width: i < si ? '100%' : i === si ? '100%' : '0%', opacity: i === si ? 1 : 0.9 }} />
            </span>
          ))}
        </div>
        {/* header */}
        <div className="absolute left-0 right-0 top-5 z-20 flex items-center gap-2 p-3">
          <Avatar user={story.author} size={36} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold text-white">{story.author?.first_name} {story.author?.last_name}</p>
            <p className="text-[11px] text-white/70">{timeAgo(story.created_at)}</p>
          </div>
          {isMine && (
            <button className="icon-btn text-white" onClick={remove} title="Delete story">
              <Icon name="trash" size={17} />
            </button>
          )}
          <button className="icon-btn text-white" onClick={onClose} title="Close">
            <Icon name="close" size={18} />
          </button>
        </div>

        {/* nav zones */}
        <button className="absolute bottom-0 left-0 top-0 z-10 w-1/3" aria-label="Previous" onClick={prev} />
        <button className="absolute bottom-0 right-0 top-0 z-10 w-1/3" aria-label="Next" onClick={next} />

        {/* media */}
        <div className="relative flex flex-1 items-center justify-center">
          {story.media_url && story.media_type === 'video' ? (
            <video src={story.media_url} autoPlay playsInline controls className="max-h-full max-w-full" />
          ) : story.media_url ? (
            <img src={story.media_url} alt="" className="max-h-full max-w-full object-contain" />
          ) : (
            <div className="flex h-full w-full items-center justify-center p-8 text-center text-2xl font-bold" style={{ background: 'linear-gradient(140deg, #0b1a3a, #061423 55%, #05221a)' }}>
              <span className="break-words text-white">{story.text}</span>
            </div>
          )}
          {story.media_url && story.text && (
            <p className="absolute bottom-16 left-3 right-3 z-20 rounded-xl bg-black/55 px-3 py-2 text-center text-sm font-semibold text-white">{story.text}</p>
          )}
          {story.music && <MusicSticker music={story.music} />}
        </div>

        {/* footer */}
        <div className="relative z-20 flex flex-col gap-2 p-3" style={{ background: 'linear-gradient(transparent, rgba(0,0,0,.75))' }}>
          {story.link && (
            <a className="neon-link text-xs" href={story.link} target="_blank" rel="noreferrer">
              <Icon name="globe" size={13} /> Open link
            </a>
          )}
          {isMine && (
            <p className="text-[11px] text-white/75">
              <Icon name="eye" size={13} /> {typeof viewers === 'number' ? viewers : detail?.viewers?.length || story.view_count || 0} views
            </p>
          )}
          <div className="flex items-center gap-2">
            <input className="input flex-1 bg-white/10 text-white" placeholder={`Reply to ${story.author?.username || 'story'}...`} value={reply} onChange={(e) => setReply(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && sendReply()} />
            <button className="icon-btn text-white" onClick={() => setReactOpen((v) => !v)} title="React">
              <Icon name="heart" size={18} />
            </button>
            <button className="btn btn-sm btn-primary" disabled={sending || !reply.trim()} onClick={sendReply}>
              {sending ? <Spinner size={14} /> : <Icon name="send" size={15} />}
            </button>
          </div>
          {reactOpen && (
            <div className="anim-pop flex justify-center gap-1 rounded-xl bg-black/60 p-2">
              {REACTIONS.map((r) => (
                <button key={r.key} className="text-2xl" title={r.label} onClick={() => react(r.key)}>
                  {r.emoji}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Story editor */
function StoryEditor({ open, onClose, onPublished }: { open: boolean; onClose: () => void; onPublished: () => void }) {
  const { user } = useAuth();
  const notify = useNotify();
  const [url, setUrl] = useState<string | null>(null);
  const [kind, setKind] = useState<'image' | 'video' | null>(null);
  const [uploading, setUploading] = useState(false);
  const [text, setText] = useState('');
  const [music, setMusic] = useState<any>(null);
  const [musicOpen, setMusicOpen] = useState(false);
  const [link, setLink] = useState('');
  const [privacy, setPrivacy] = useState('public');
  const [tagged, setTagged] = useState<any[]>([]);
  const [tagQ, setTagQ] = useState('');
  const [tagResults, setTagResults] = useState<any[]>([]);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [stickerScale, setStickerScale] = useState(1);
  const [publishing, setPublishing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setUrl(null);
      setKind(null);
      setText('');
      setMusic(null);
      setLink('');
      setPrivacy('public');
      setTagged([]);
      setTagQ('');
      setErr(null);
      setStickerScale(1);
    }
  }, [open]);

  useEffect(() => {
    if (!open || tagQ.trim().length < 1) {
      setTagResults([]);
      return;
    }
    const t = setTimeout(async () => {
      try {
        const r = await api(`/search?q=${encodeURIComponent(tagQ.trim())}`);
        setTagResults((r.users || []).slice(0, 6));
      } catch {
        setTagResults([]);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [tagQ, open]);

  const pickFile = async (f: File | null) => {
    if (!f) return;
    setErr(null);
    setUploading(true);
    try {
      const up = await uploadFile(f);
      setUrl(up.url);
      const k = mediaKind(up.url);
      setKind(k === 'video' ? 'video' : 'image');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setUploading(false);
    }
  };

  const publish = async () => {
    if (!url && !text.trim()) {
      setErr('Add a photo, video or text to your story.');
      return;
    }
    setPublishing(true);
    setErr(null);
    try {
      await api('/stories', {
        method: 'POST',
        body: {
          media_url: url,
          media_type: kind || 'text',
          text: text.trim() || null,
          music: music ? { ...music, scale: stickerScale, x: music.x ?? 50, y: music.y ?? 76 } : null,
          link: link.trim() || null,
          privacy,
          tagged: tagged.map((t) => t.id),
        },
      });
      notify('Story published · expires in 24h');
      onPublished();
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPublishing(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Create Story" maxWidth={560}>
      <div className="flex flex-col gap-3">
        {err && <div className="text-sm" style={{ color: 'var(--red)' }}>{err}</div>}
        {!url ? (
          <button className="glass-2 flex h-44 flex-col items-center justify-center gap-2 rounded-xl" onClick={() => fileRef.current?.click()} disabled={uploading}>
            {uploading ? <Spinner /> : <Icon name="image" size={30} />}
            <span className="text-sm font-semibold">{uploading ? 'Uploading...' : 'Choose photo or video'}</span>
            <span className="faint text-xs">JPG, PNG, WEBP, MP4 · max 25MB</span>
          </button>
        ) : (
          <div className="relative mx-auto aspect-[9/16] max-h-[46vh] w-auto overflow-hidden rounded-xl bg-black">
            {kind === 'video' ? (
              <video src={url} playsInline controls className="h-full w-full object-contain" />
            ) : (
              <img src={url} alt="story preview" className="h-full w-full object-contain" />
            )}
            {text && <p className="absolute bottom-3 left-2 right-2 text-center text-sm font-bold text-white drop-shadow">{text}</p>}
            {music && <MusicSticker music={music} scale={stickerScale} editable onMove={(x, y) => setMusic({ ...music, x, y })} />}
            <button className="icon-btn absolute right-2 top-2 bg-black/50" onClick={() => { setUrl(null); setKind(null); }} title="Remove media">
              <Icon name="close" size={16} />
            </button>
          </div>
        )}
        <input ref={fileRef} type="file" accept="image/*,video/*" className="hidden" onChange={(e) => pickFile(e.target.files?.[0] || null)} />

        <div className="relative">
          <textarea className="input" rows={2} placeholder="Add text to your story..." value={text} onChange={(e) => setText(e.target.value)} />
          <div className="mt-1 flex flex-wrap items-center gap-1">
            <button className="chip" onClick={() => setEmojiOpen((v) => !v)}>😀 Emoji</button>
            {url && (
              <button className="btn btn-sm btn-ghost" onClick={() => fileRef.current?.click()}>
                <Icon name="refresh" size={14} /> Change media
              </button>
            )}
            <button className={`chip ${music ? 'chip-active' : ''}`} onClick={() => setMusicOpen((v) => !v)}>
              <Icon name="music" size={14} /> {music ? 'Change music' : 'Add Music'}
            </button>
            {music && (
              <>
                <input type="range" min={0.7} max={1.6} step={0.05} value={stickerScale} onChange={(e) => setStickerScale(Number(e.target.value))} className="w-24" title="Sticker size" />
                <button className="chip" onClick={() => setMusic(null)}>
                  <Icon name="close" size={13} /> Remove music
                </button>
              </>
            )}
          </div>
          {emojiOpen && (
            <div className="anim-pop mt-2 flex flex-wrap gap-1 rounded-xl p-2" style={{ background: 'var(--bg3)' }}>
              {EMOJIS.map((e) => (
                <button key={e} className="text-xl" onClick={() => setText((t) => t + e)}>
                  {e}
                </button>
              ))}
            </div>
          )}
          {musicOpen && (
            <div className="glass mt-2 rounded-xl p-3">
              <MusicPicker value={music} onChange={setMusic} onClose={() => setMusicOpen(false)} />
            </div>
          )}
        </div>

        <div className="grid-2">
          <input className="input" placeholder="Link (optional)" value={link} onChange={(e) => setLink(e.target.value)} />
          <select className="input" value={privacy} onChange={(e) => setPrivacy(e.target.value)}>
            <option value="public">Public</option>
            <option value="friends">Friends</option>
            <option value="followers">Followers</option>
            <option value="only_me">Only Me</option>
          </select>
        </div>

        <div>
          <input className="input" placeholder="Tag friends..." value={tagQ} onChange={(e) => setTagQ(e.target.value)} />
          {tagResults.length > 0 && (
            <div className="mt-1 flex flex-col gap-1">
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
                  <Avatar user={u} size={28} />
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

        <div className="flex justify-end gap-2">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={publishing || uploading} onClick={publish}>
            {publishing ? <Spinner size={15} /> : <Icon name="plus" size={16} />} Publish Story
          </button>
        </div>
        <p className="faint text-[11px]">Signed in as @{user?.username}. Stories are visible only to the audience you pick and expire after 24 hours.</p>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ Stories bar */
export function StoriesBar() {
  const { user } = useAuth();
  const notify = useNotify();
  const [groups, setGroups] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [editorOpen, setEditorOpen] = useState(false);
  const [viewer, setViewer] = useState<{ gi: number; si: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await api('/stories');
      const list: any[] = r.groups || [];
      // my own stories first
      list.sort((a, b) => (a.user_id === user?.id ? -1 : b.user_id === user?.id ? 1 : 0));
      setGroups(list);
    } catch (e) {
      /* keep previous */
    } finally {
      setLoading(false);
    }
  }, [user?.id]);

  useEffect(() => {
    load();
  }, [load]);

  const mine = groups.find((g) => g.user_id === user?.id);

  return (
    <section className="glass mb-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="h3 flex items-center gap-2">
          <Icon name="sparkles" size={16} /> Stories
        </h3>
        <button className="btn btn-sm btn-primary" onClick={() => setEditorOpen(true)}>
          <Icon name="plus" size={15} /> Add Story
        </button>
      </div>
      <div className="mt-3 flex gap-3 overflow-x-auto pb-1 no-scrollbar">
        <button className="flex w-[76px] flex-none flex-col items-center gap-1" onClick={() => setEditorOpen(true)}>
          <span className="ring-2 rounded-full p-0.5" style={{ borderColor: 'var(--blue)', boxShadow: '0 0 12px rgba(47,139,255,.5)' }}>
            <Avatar user={user} size={58} />
          </span>
          <span className="w-full truncate text-center text-xs font-semibold">
            {mine ? 'Your story' : 'Add story'}
          </span>
          <span className="badge badge-blue">+</span>
        </button>
        {loading && <div className="flex items-center px-3"><Spinner size={18} /></div>}
        {!loading && groups.length === 0 && <p className="muted self-center text-xs">No stories yet — add the first one.</p>}
        {groups.map((g, gi) => (
          <button
            key={g.user_id}
            className="flex w-[76px] flex-none flex-col items-center gap-1"
            onClick={() => {
              const seen = g.stories.findIndex((s: any) => !s.viewed && !s.is_viewed);
              setViewer({ gi, si: seen >= 0 ? seen : 0 });
            }}
            title={`${g.author?.first_name || ''} ${g.author?.last_name || ''}`}
          >
            <span
              className={`rounded-full p-0.5 ${g.all_viewed ? 'ring-1' : 'ring-2'}`}
              style={{
                boxShadow: g.all_viewed ? 'none' : '0 0 14px rgba(0,229,141,.55)',
                borderColor: g.all_viewed ? 'var(--line)' : 'var(--green)',
              }}
            >
              <Avatar user={g.author} size={58} />
            </span>
            <span className="w-full truncate text-center text-xs">{g.user_id === user?.id ? 'You' : g.author?.first_name || g.author?.username || 'User'}</span>
          </button>
        ))}
      </div>
      <StoryEditor open={editorOpen} onClose={() => setEditorOpen(false)} onPublished={load} />
      {viewer && (
        <StoryViewer
          groups={groups}
          startGi={viewer.gi}
          startSi={viewer.si}
          onClose={() => setViewer(null)}
          onChanged={load}
        />
      )}
    </section>
  );
}
