import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, fmtNum, mediaKind, timeAgo, uploadFile } from '../lib/api';
import { useAuth, useRoute } from '../lib/store';
import { useNotify } from '../lib/notify';
import { Avatar, Empty, ErrorBox, Icon, Loading, Modal, Spinner } from '../components/ui';
import { MusicPicker, EMOJIS } from '../components/Stories';

function vUrl(v: any) {
  return v.url || v.video_url || v.media_url || '';
}
function vCover(v: any) {
  return v.cover_url || v.cover || v.thumbnail || v.thumbnail_url || null;
}
function vAuthor(v: any) {
  return v.author || v.user || {};
}

/* ------------------------------------------------------------------ Upload modal */
export function VideoUpload({ open, onClose, onPosted }: { open: boolean; onClose: () => void; onPosted: (v: any) => void }) {
  const { user } = useAuth();
  const notify = useNotify();
  const [url, setUrl] = useState<string | null>(null);
  const [cover, setCover] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [music, setMusic] = useState<any>(null);
  const [musicOpen, setMusicOpen] = useState(false);
  const [tags, setTags] = useState('');
  const [tagged, setTagged] = useState<any[]>([]);
  const [tagQ, setTagQ] = useState('');
  const [tagResults, setTagResults] = useState<any[]>([]);
  const [privacy, setPrivacy] = useState('public');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const videoRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setUrl(null);
      setCover(null);
      setDescription('');
      setMusic(null);
      setTags('');
      setTagged([]);
      setPrivacy('public');
      setErr(null);
      setMusicOpen(false);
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
        setTagResults((r.users || []).slice(0, 6));
      } catch {
        setTagResults([]);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [tagQ]);

  const upload = async (f: File | null, which: 'video' | 'cover') => {
    if (!f) return;
    setErr(null);
    setUploading(which);
    try {
      const up = await uploadFile(f);
      if (which === 'video') {
        if (mediaKind(up.url) !== 'video') throw new Error('Please choose a video file.');
        setUrl(up.url);
      } else setCover(up.url);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setUploading(null);
    }
  };

  const publish = async () => {
    if (!url) {
      setErr('Choose a video to upload.');
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const hashtags = Array.from(new Set([...(description.match(/#[A-Za-z0-9_\u0400-\u04FF]+/g) || []), ...(tags.match(/#?[A-Za-z0-9_\u0400-\u04FF]+/g) || []).map((t) => (t.startsWith('#') ? t : `#${t}`))].map((h) => h.replace('#', '').toLowerCase())));
      const r = await api('/videos', {
        method: 'POST',
        body: {
          url,
          cover_url: cover,
          description: description.trim(),
          music: music ? { id: music.id, title: music.title || music.name, artist: music.artist, cover_url: music.cover_url, preview_url: music.preview_url, external_url: music.external_url } : null,
          hashtags,
          tagged: tagged.map((t) => t.id),
          privacy,
        },
      });
      notify('Video published');
      onPosted(r?.video || null);
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Upload Video" maxWidth={560}>
      <div className="flex flex-col gap-3">
        {err && <div className="text-sm" style={{ color: 'var(--red)' }}>{err}</div>}
        {!url ? (
          <button className="glass-2 flex h-44 flex-col items-center justify-center gap-2 rounded-xl" onClick={() => videoRef.current?.click()} disabled={!!uploading}>
            {uploading ? <Spinner /> : <Icon name="video" size={30} />}
            <span className="text-sm font-semibold">{uploading === 'video' ? 'Uploading video...' : 'Choose video'}</span>
            <span className="faint text-xs">MP4, WEBM, MOV · max 50MB</span>
          </button>
        ) : (
          <div className="flex gap-3">
            <div className="relative h-48 w-32 flex-none overflow-hidden rounded-xl bg-black">
              <video src={url} muted playsInline className="h-full w-full object-cover" />
              {cover && <img src={cover} alt="" className="absolute inset-0 h-full w-full object-cover opacity-70" />}
            </div>
            <div className="flex flex-1 flex-col gap-2">
              <video src={url} controls playsInline className="w-full rounded-xl" />
              <div className="flex gap-2">
                <button className="btn btn-sm btn-ghost" onClick={() => videoRef.current?.click()}>
                  <Icon name="refresh" size={14} /> Change video
                </button>
                <button className="btn btn-sm btn-ghost" onClick={() => coverRef.current?.click()}>
                  <Icon name="image" size={14} /> {uploading === 'cover' ? 'Uploading...' : cover ? 'Change cover' : 'Pick cover'}
                </button>
                {cover && <button className="btn btn-sm btn-ghost" onClick={() => setCover(null)}>Remove cover</button>}
              </div>
            </div>
          </div>
        )}
        <input ref={videoRef} type="file" accept="video/*" className="hidden" onChange={(e) => upload(e.target.files?.[0] || null, 'video')} />
        <input ref={coverRef} type="file" accept="image/*" className="hidden" onChange={(e) => upload(e.target.files?.[0] || null, 'cover')} />

        <div className="relative">
          <textarea className="input" rows={3} placeholder="Describe your video... #hashtags #fyp" value={description} onChange={(e) => setDescription(e.target.value)} />
          <div className="mt-1 flex items-center gap-1">
            <button className="chip" onClick={() => setEmojiOpen((v) => !v)}>😀 Emojis</button>
            <button className={`chip ${musicOpen || music ? 'chip-active' : ''}`} onClick={() => setMusicOpen((v) => !v)}>
              <Icon name="music" size={14} /> {music ? 'Change music' : 'Add Music'}
            </button>
          </div>
          {emojiOpen && (
            <div className="anim-pop mt-2 flex flex-wrap gap-1 rounded-xl p-2" style={{ background: 'var(--bg3)' }}>
              {EMOJIS.map((e) => (
                <button key={e} className="text-xl" onClick={() => setDescription((t) => t + e)}>{e}</button>
              ))}
            </div>
          )}
        </div>

        {music && (
          <div className="flex items-center gap-2 rounded-xl px-3 py-2" style={{ background: 'var(--bg3)' }}>
            <Icon name="music" size={15} />
            <span className="truncate text-xs font-semibold">{music.title || music.name}</span>
            <span className="muted truncate text-xs">{music.artist}</span>
            {music.preview_url && <audio src={music.preview_url} controls className="ml-auto h-7 max-w-[130px]" />}
            <button className="icon-btn" onClick={() => setMusic(null)}><Icon name="close" size={14} /></button>
          </div>
        )}
        {musicOpen && (
          <div className="glass rounded-xl p-3">
            <MusicPicker value={music} onChange={setMusic} onClose={() => setMusicOpen(false)} />
          </div>
        )}

        <div className="grid-2">
          <input className="input" placeholder="Hashtags: music dance romaone" value={tags} onChange={(e) => setTags(e.target.value)} />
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
                <button key={u.id} className="list-row" onClick={() => { if (!tagged.some((t) => t.id === u.id)) setTagged([...tagged, u]); setTagQ(''); setTagResults([]); }}>
                  <Avatar user={u} size={26} />
                  <span className="text-sm">{u.first_name} {u.last_name}</span>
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
          <button className="btn btn-primary" disabled={busy || !!uploading} onClick={publish}>
            {busy ? <Spinner size={15} /> : <Icon name="upload" size={15} />} Publish
          </button>
        </div>
        <p className="faint text-[11px]">Posting as @{user?.username}</p>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ Video feed item */
function VideoItem({ video, onChanged, onOpenComments }: { video: any; onChanged: (v: any) => void; onOpenComments: (v: any) => void }) {
  const { user } = useAuth();
  const { navigate } = useRoute();
  const notify = useNotify();
  const ref = useRef<HTMLDivElement>(null);
  const vid = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const author = vAuthor(video);

  useEffect(() => {
    const el = ref.current;
    const v = vid.current;
    if (!el || !v) return;
    const io = new IntersectionObserver(
      (entries) => {
        const e = entries[0];
        if (e.isIntersecting && e.intersectionRatio > 0.6) {
          v.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
          api(`/videos/${video.id}/view`, { method: 'POST', body: {} }).catch(() => {});
        } else {
          v.pause();
          setPlaying(false);
        }
      },
      { threshold: [0, 0.6, 1] }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [video.id]);

  const act = async (path: string, body: any = {}) => {
    setBusy(true);
    try {
      const r = await api(path, { method: 'POST', body });
      if (r?.video) onChanged(r.video);
      else onChanged({ ...video });
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const togglePlay = () => {
    const v = vid.current;
    if (!v) return;
    if (v.paused) {
      v.play().then(() => setPlaying(true)).catch(() => {});
    } else {
      v.pause();
      setPlaying(false);
    }
  };

  const share = async () => {
    const link = `${window.location.origin}/videos?video=${video.id}`;
    try {
      if (navigator.share) await navigator.share({ title: video.description || 'ROMAONE video', url: link });
      else {
        await navigator.clipboard.writeText(link);
        notify('Video link copied');
      }
    } catch {
      /* user dismissed share sheet */
    }
  };

  return (
    <div ref={ref} className="video-stage relative">
      <video
        ref={vid}
        src={vUrl(video)}
        poster={vCover(video) || undefined}
        loop
        muted={muted}
        playsInline
        className="video-el"
        onClick={togglePlay}
      />
      {!playing && (
        <button className="absolute inset-0 flex items-center justify-center" onClick={togglePlay} aria-label="Play">
          <span className="glass flex h-16 w-16 items-center justify-center rounded-full">
            <Icon name="play" size={26} filled />
          </span>
        </button>
      )}

      {/* top row */}
      <div className="absolute left-0 right-0 top-0 z-10 flex items-center gap-2 p-3">
        <button className="chip" onClick={() => setMuted((m) => !m)}>
          <Icon name={muted ? 'mute' : 'volume'} size={15} /> {muted ? 'Muted' : 'Sound'}
        </button>
        <span className="chip"><Icon name="eye" size={14} /> {fmtNum(Number(video.views || video.view_count || 0))}</span>
        {video.is_mine && (
          <button
            className="chip ml-auto"
            style={{ color: 'var(--red)' }}
            onClick={async () => {
              if (!window.confirm('Delete this video?')) return;
              try {
                await api(`/videos/${video.id}`, { method: 'DELETE' });
                notify('Video deleted');
                onChanged({ ...video, __deleted: true });
              } catch (e) {
                notify(errMsg(e), 'err');
              }
            }}
          >
            <Icon name="trash" size={14} /> Delete
          </button>
        )}
      </div>

      {/* metadata */}
      <div className="absolute bottom-0 left-0 right-16 z-10 flex flex-col gap-1 p-3 pb-6">
        <button className="flex w-fit items-center gap-2" onClick={() => navigate(`/profile/${author.id}`)}>
          <Avatar user={author} size={38} />
          <span className="min-w-0 text-left">
            <span className="block truncate text-sm font-bold text-white drop-shadow">{author.first_name} {author.last_name}</span>
            <span className="block truncate text-[11px] text-white/75">@{author.username}</span>
          </span>
        </button>
        {!video.is_mine && (
          <button
            className="btn btn-sm w-fit"
            style={{ background: video.is_following ? 'var(--bg3)' : 'var(--green)', color: video.is_following ? 'var(--text)' : '#04120c' }}
            disabled={busy}
            onClick={() => act(`/users/${author.id}/follow`)}
          >
            <Icon name={video.is_following ? 'check' : 'user-plus'} size={14} /> {video.is_following ? 'Following' : 'Follow'}
          </button>
        )}
        {video.description && <p className="whitespace-pre-wrap break-words text-sm font-medium text-white drop-shadow">{video.description}</p>}
        {video.music && (
          <p className="flex items-center gap-1 text-xs text-white/85">
            <Icon name="music" size={13} /> {video.music.title || video.music.name} · {video.music.artist}
          </p>
        )}
        <p className="text-[11px] text-white/60">{timeAgo(video.created_at)}</p>
      </div>

      {/* actions rail */}
      <div className="absolute bottom-6 right-2 z-10 flex flex-col items-center gap-3">
        <button className="v-act" onClick={() => act(`/videos/${video.id}/like`)} disabled={busy}>
          <Icon name="heart" size={26} filled={!!video.liked} className={video.liked ? 'text-[color:var(--red)]' : 'text-white'} />
          <span>{fmtNum(Number(video.likes || video.like_count || 0))}</span>
        </button>
        <button className="v-act" onClick={() => onOpenComments(video)}>
          <Icon name="comment" size={25} className="text-white" />
          <span>{fmtNum(Number(video.comments_count || 0))}</span>
        </button>
        <button className="v-act" onClick={() => act(`/videos/${video.id}/favorite`)} disabled={busy}>
          <Icon name="bookmark" size={25} filled={!!video.favorited} className={video.favorited ? 'text-[color:var(--yellow)]' : 'text-white'} />
          <span>Favorite</span>
        </button>
        <button className="v-act" onClick={share}>
          <Icon name="share" size={25} className="text-white" />
          <span>Share</span>
        </button>
        {video.music?.preview_url && <audio src={video.music.preview_url} controls className="hidden" />}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Comments drawer */
function VideoComments({ video, onClose }: { video: any | null; onClose: () => void }) {
  const { user } = useAuth();
  const notify = useNotify();
  const [comments, setComments] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!video) return;
    setLoading(true);
    setErr(null);
    try {
      const r = await api(`/videos/${video.id}/comments`);
      setComments(r.comments || []);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [video?.id]);

  useEffect(() => {
    if (video) load();
  }, [video?.id, load]);

  const send = async () => {
    if (!video || !text.trim()) return;
    setSending(true);
    try {
      await api(`/videos/${video.id}/comments`, { method: 'POST', body: { content: text.trim() } });
      setText('');
      await load();
    } catch (e) {
      notify(errMsg(e), 'err');
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal open={!!video} onClose={onClose} title={`Comments (${comments.length})`} maxWidth={480}>
      <div className="flex flex-col gap-3">
        {loading ? (
          <div className="flex justify-center py-4"><Spinner /></div>
        ) : err ? (
          <ErrorBox message={err} onRetry={load} />
        ) : comments.length === 0 ? (
          <p className="muted py-4 text-center text-sm">No comments yet. Start the conversation!</p>
        ) : (
          <div className="flex max-h-[50vh] flex-col gap-3 overflow-y-auto pr-1">
            {comments.map((c) => (
              <div key={c.id} className="flex items-start gap-2">
                <Avatar user={c.author} size={30} />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold">{c.author?.first_name} {c.author?.last_name} <span className="faint font-normal">{timeAgo(c.created_at)}</span></p>
                  <p className="whitespace-pre-wrap break-words text-sm">{c.content}</p>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-center gap-2">
          <Avatar user={user} size={30} />
          <input
            className="input flex-1"
            placeholder="Add a comment..."
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && send()}
          />
          <button className="btn btn-primary btn-sm" disabled={sending || !text.trim()} onClick={send}>
            {sending ? <Spinner size={14} /> : <Icon name="send" size={15} />}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ Videos page */
export default function Videos() {
  const { query } = useRoute();
  const [videos, setVideos] = useState<any[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [commentsFor, setCommentsFor] = useState<any | null>(null);
  const [sort, setSort] = useState('foryou');
  const focusId = Number(query.get('video') || 0);

  const load = useCallback(
    async (reset: boolean, cur?: number | null) => {
      if (reset) {
        setLoading(true);
        setErr(null);
      } else setMore(true);
      try {
        const params = new URLSearchParams();
        params.set('limit', '10');
        if (sort) params.set('sort', sort);
        if (!reset && cur) params.set('cursor', String(cur));
        const r = await api(`/videos?${params.toString()}`);
        let list: any[] = r.videos || [];
        if (focusId) list = [...list].sort((a, b) => (a.id === focusId ? -1 : b.id === focusId ? 1 : 0));
        setVideos((prev) => (reset ? list : [...prev, ...list]));
        setCursor(r.next_cursor ?? null);
      } catch (e) {
        if (reset) setErr(errMsg(e));
      } finally {
        setLoading(false);
        setMore(false);
      }
    },
    [sort, focusId]
  );

  useEffect(() => {
    load(true);
  }, [sort, focusId]);

  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && cursor && !more && !loading) load(false, cursor);
      },
      { rootMargin: '600px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [cursor, more, loading, load]);

  const patch = (nv: any) => {
    if (nv.__deleted) {
      setVideos((list) => list.filter((v) => v.id !== nv.id));
      return;
    }
    setVideos((list) => list.map((v) => (v.id === nv.id ? { ...v, ...nv } : v)));
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="glass flex flex-wrap items-center gap-2 p-3">
        <h2 className="h2 flex items-center gap-2"><Icon name="video" size={20} /> ROMAONE Videos</h2>
        <div className="ml-auto flex items-center gap-2">
          <select className="input" style={{ width: 'auto' }} value={sort} onChange={(e) => setSort(e.target.value)}>
            <option value="foryou">For You</option>
            <option value="recent">Recent</option>
            <option value="popular">Popular</option>
            <option value="following">Following</option>
          </select>
          <button className="btn btn-primary btn-sm" onClick={() => setUploadOpen(true)}>
            <Icon name="upload" size={15} /> Upload Video
          </button>
        </div>
      </div>

      {loading ? (
        <Loading label="Loading videos..." />
      ) : err ? (
        <ErrorBox message={err} onRetry={() => load(true)} />
      ) : videos.length === 0 ? (
        <Empty
          icon="video"
          title="No videos yet"
          text="Be the first creator on ROMAONE — upload your first short video."
          action={{ label: 'Upload Video', onClick: () => setUploadOpen(true) }}
        />
      ) : (
        <div className="mx-auto flex w-full max-w-[440px] snap-y flex-col gap-3 overflow-y-auto no-scrollbar" style={{ scrollSnapType: 'y mandatory' }}>
          {videos.map((v) => (
            <VideoItem key={v.id} video={v} onChanged={patch} onOpenComments={setCommentsFor} />
          ))}
          <div ref={sentinel} />
          {more && <div className="flex justify-center py-4"><Spinner size={20} /></div>}
        </div>
      )}

      <VideoUpload
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onPosted={(v) => {
          if (v) setVideos((list) => [v, ...list]);
        }}
      />
      <VideoComments video={commentsFor} onClose={() => setCommentsFor(null)} />
    </div>
  );
}
