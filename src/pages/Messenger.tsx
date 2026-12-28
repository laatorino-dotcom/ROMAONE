import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, errMsg, fmtDuration, fmtNum, fullName, mediaKind, timeAgo, uploadFile } from '../lib/api';
import { useAuth, useRoute } from '../lib/store';
import { useNotify } from '../lib/notify';
import { useWs, addChannels, removeChannels } from '../lib/ws';
import { useCall } from '../lib/calls';
import { Avatar, Empty, ErrorBox, Icon, Loading, Modal, Spinner } from '../components/ui';
import { EMOJIS } from '../components/Stories';

type Msg = any;

const QUICK_REACTS = ['❤️', '😂', '👍', '😮', '😢', '🔥'];

function convTitle(c: any, meId: number) {
  if (!c) return 'Conversation';
  if (c.is_group) return c.name || 'Group chat';
  const other = (c.members || []).find((m: any) => (m.user?.id ?? m.id) !== meId) || (c.members || [])[0];
  const u = other?.user || other;
  return u ? (u.name || fullName(u) || u.username) : 'Conversation';
}
function convOther(c: any, meId: number) {
  if (!c || c.is_group) return null;
  const other = (c.members || []).find((m: any) => (m.user?.id ?? m.id) !== meId) || (c.members || [])[0];
  return other?.user || other || null;
}
function convAvatarUser(c: any, meId: number) {
  if (!c) return null;
  if (c.is_group) return { name: c.name || 'Group', avatar: c.avatar, username: c.name || 'group' };
  return convOther(c, meId);
}

export default function Messenger() {
  const notify = useNotify();
  const { user } = useAuth();
  const { path, navigate } = useRoute();
  const meId = user?.id;
  const call = useCall();

  const routeId = useMemo(() => {
    const m = path.match(/^\/messages\/(\d+)/);
    return m ? Number(m[1]) : null;
  }, [path]);

  const [convs, setConvs] = useState<any[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listErr, setListErr] = useState('');
  const [q, setQ] = useState('');

  const [activeId, setActiveId] = useState<number | null>(routeId);
  const [conv, setConv] = useState<any>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [msgLoading, setMsgLoading] = useState(false);
  const [msgErr, setMsgErr] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [convErr, setConvErr] = useState('');

  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [editing, setEditing] = useState<Msg | null>(null);
  const [editText, setEditText] = useState('');
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [typers, setTypers] = useState<Record<number, number>>({});
  const [reactFor, setReactFor] = useState<Msg | null>(null);
  const [menuFor, setMenuFor] = useState<Msg | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [msgSearch, setMsgSearch] = useState('');
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [seenIds, setSeenIds] = useState<Record<number, boolean>>({});
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [newOpen, setNewOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const listEndRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);
  const recRef = useRef<{ rec: MediaRecorder; chunks: Blob[]; stream: MediaStream; timer: any; started: number } | null>(null);
  const typingSentRef = useRef(0);
  const activeIdRef = useRef<number | null>(routeId);
  activeIdRef.current = activeId;

  /* ---------------------------------------------------------- conversation list */
  const loadConvs = useCallback(async () => {
    setListErr('');
    try {
      const r: any = await api.get('/conversations');
      setConvs(r.conversations || r.items || []);
    } catch (e) { setListErr(errMsg(e)); } finally { setListLoading(false); }
  }, []);
  useEffect(() => { loadConvs(); }, [loadConvs]);

  /* ---------------------------------------------------------- open conversation */
  const openConv = useCallback(async (id: number, keepUrl = false) => {
    setActiveId(id);
    setConv(null); setMessages([]); setSeenIds({}); setMsgErr(''); setMsgLoading(true);
    setReplyTo(null); setEditing(null); setTypers({}); setMsgSearch(''); setSearchOpen(false); setPinnedOpen(false);
    if (!keepUrl) window.history.pushState(null, '', `/messages/${id}`);
    try {
      const [c, m]: any = await Promise.all([
        api.get(`/conversations/${id}`),
        api.get(`/conversations/${id}/messages?limit=50`),
      ]);
      setConv(c.conversation || c);
      const list: Msg[] = m.messages || m.items || [];
      setMessages(list);
      setHasMore(!!(m.has_more ?? m.next_before ?? (list.length >= 50)));
      api.post(`/conversations/${id}/read`, {}).catch(() => {});
      setConvs((p) => p.map((x) => (x.id === id ? { ...x, unread_count: 0 } : x)));
      requestAnimationFrame(() => listEndRef.current?.scrollIntoView({ behavior: 'auto' }));
    } catch (e) { setMsgErr(errMsg(e)); } finally { setMsgLoading(false); }
  }, []);

  useEffect(() => { if (routeId && routeId !== activeIdRef.current) openConv(routeId, true); if (!routeId && activeId) { setActiveId(null); setConv(null); setMessages([]); } /* eslint-disable-next-line */ }, [routeId]);

  const loadOlder = async () => {
    if (!activeId || loadingMore || messages.length === 0) return;
    setLoadingMore(true);
    try {
      const oldest = messages[0];
      const r: any = await api.get(`/conversations/${activeId}/messages?before=${oldest.id}&limit=40`);
      const list: Msg[] = r.messages || r.items || [];
      if (list.length === 0) setHasMore(false);
      setMessages((p) => {
        const ids = new Set(p.map((x) => x.id));
        return [...list.filter((x) => !ids.has(x.id)), ...p];
      });
    } catch (e) { notify(errMsg(e), 'err'); } finally { setLoadingMore(false); }
  };

  /* ---------------------------------------------------------- realtime */
  useEffect(() => {
    if (!activeId) return;
    addChannels([`conv:${activeId}`]);
    return () => { removeChannels([`conv:${activeId}`]); };
  }, [activeId]);

  useWs((m: any) => {
    if (!m || !m.type) return;
    if (m.type === 'typing') {
      const cid = m.conversation_id ?? m.id;
      if (cid === activeIdRef.current && m.user_id !== meId) {
        setTypers((p) => ({ ...p, [m.user_id]: Date.now() }));
        setTimeout(() => setTypers((p) => { const n = { ...p }; if (Date.now() - (n[m.user_id] || 0) >= 2800) delete n[m.user_id]; return n; }), 3200);
      }
      return;
    }
    if (m.type === 'conversation:new' || m.type === 'conversation:update') {
      const c = m.conversation || m.conv;
      if (c && c.id) {
        setConvs((p) => {
          const exists = p.some((x) => x.id === c.id);
          const merged = exists ? p.map((x) => (x.id === c.id ? { ...x, ...c } : x)) : [c, ...p];
          return merged.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
        });
        if (activeIdRef.current === c.id) setConv((prev: any) => ({ ...(prev || {}), ...c }));
      }
      loadConvs();
      return;
    }
    if (m.type === 'conversation:removed') {
      setConvs((p) => p.filter((x) => x.id !== m.conversation_id));
      if (activeIdRef.current === m.conversation_id) { setActiveId(null); setConv(null); setMessages([]); navigate('/messages'); }
      return;
    }
    if (m.type === 'message:new' || m.type === 'message') {
      const msg = m.message || m.data || m;
      if (!msg || !msg.id || !msg.conversation_id) return;
      if (msg.conversation_id === activeIdRef.current) {
        setMessages((p) => {
          if (p.some((x) => x.id === msg.id)) return p.map((x) => (x.id === msg.id ? { ...x, ...msg } : x));
          const tmpIdx = p.findIndex((x) => x.id < 0 && x.sender_id === msg.sender_id && x.content === msg.content);
          if (tmpIdx >= 0) { const n = [...p]; n[tmpIdx] = { ...msg, _acked: true }; return n; }
          return [...p, msg];
        });
        if (msg.sender_id !== meId) {
          api.post(`/conversations/${msg.conversation_id}/read`, {}).catch(() => {});
          setTypers((p) => { const n = { ...p }; delete n[msg.sender_id]; return n; });
        }
        requestAnimationFrame(() => listEndRef.current?.scrollIntoView({ behavior: 'smooth' }));
      }
      setConvs((p) => {
        const updated = p.map((c) => (c.id === msg.conversation_id
          ? {
              ...c, last_message: msg, updated_at: msg.created_at,
              unread_count: msg.conversation_id === activeIdRef.current || msg.sender_id === meId ? 0 : (c.unread_count || 0) + 1,
            }
          : c));
        return updated.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
      });
      if (msg.conversation_id !== activeIdRef.current && msg.sender_id !== meId) {
        const c = convs.find((x) => x.id === msg.conversation_id);
        notify(`${c ? convTitle(c, meId) : 'New message'}: ${msg.type === 'text' ? String(msg.content || '').slice(0, 60) : `[${msg.type}]`}`, 'info');
      }
      return;
    }
    if (m.type === 'message:update') {
      const msg = m.message || m.data;
      if (msg && msg.id) setMessages((p) => p.map((x) => (x.id === msg.id ? { ...x, ...msg } : x)));
      return;
    }
    if (m.type === 'message:delete') {
      const mid = m.message_id ?? m.id;
      const cid = m.conversation_id;
      if (m.for_all) {
        setMessages((p) => p.map((x) => (x.id === mid ? { ...x, deleted_for_all: 1, content: '', media_url: null } : x)));
      } else if (cid === activeIdRef.current) {
        setMessages((p) => p.filter((x) => x.id !== mid));
      }
      return;
    }
    if (m.type === 'message:seen') {
      if (m.conversation_id === activeIdRef.current) {
        setSeenIds((p) => ({ ...p, _last: Date.now() } as any));
        setMessages((p) => p.map((x) => (x.sender_id === meId ? { ...x, _seen: 1 } : x)));
      }
      return;
    }
  });

  /* ---------------------------------------------------------- sending */
  const pushLocal = (partial: Msg) => {
    const tmp: Msg = {
      id: -Date.now(), conversation_id: activeId, sender_id: meId, user: user, mine: true, type: 'text',
      content: '', created_at: new Date().toISOString(), _pending: true, reactions: [], ...partial,
    };
    setMessages((p) => [...p, tmp]);
    requestAnimationFrame(() => listEndRef.current?.scrollIntoView({ behavior: 'smooth' }));
    return tmp;
  };

  const sendMessage = async (payload: { type?: string; content?: string; media_url?: string; reply_to?: number }, tmp: Msg) => {
    if (!activeId) return;
    try {
      const r: any = await api.post(`/conversations/${activeId}/messages`, payload);
      const saved = r.message || r;
      setMessages((p) => p.map((x) => (x.id === tmp.id ? { ...saved, _acked: true } : x)));
      setConvs((p) => {
        const updated = p.map((c) => (c.id === activeId ? { ...c, last_message: saved, updated_at: saved.created_at } : c));
        return updated.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
      });
    } catch (e) {
      setMessages((p) => p.map((x) => (x.id === tmp.id ? { ...x, _failed: errMsg(e) } : x)));
      notify(errMsg(e), 'err');
    }
  };

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeId || sending) return;
    const body = text.trim();
    if (!body) return;
    if (editing) return saveEdit();
    setSending(true); setText(''); setEmojiOpen(false);
    const tmp = pushLocal({ content: body, reply_to: replyTo?.id, type: 'text' });
    setReplyTo(null);
    await sendMessage({ type: 'text', content: body, reply_to: replyTo?.id }, tmp);
    setSending(false);
  };

  const sendAttachment = async (file: File | null | undefined, forcedType?: string) => {
    if (!file || !activeId) return;
    setAttachOpen(false);
    setUploading(true);
    try {
      const url = await uploadFile(file);
      const kind = forcedType || mediaKind(file) || 'document';
      const type = kind === 'image' ? 'image' : kind === 'video' ? 'video' : 'document';
      const tmp = pushLocal({ type, media_url: url, content: type === 'document' ? file.name : '' });
      await sendMessage({ type, media_url: url, content: type === 'document' ? file.name : '', reply_to: replyTo?.id }, tmp);
      setReplyTo(null);
    } catch (e) { notify(errMsg(e), 'err'); } finally { setUploading(false); }
  };

  const startRec = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        clearInterval(recRef.current?.timer);
        const secs = Math.max(1, Math.round((Date.now() - (recRef.current?.started || Date.now())) / 1000));
        setRecording(false); setRecSec(0);
        if (chunks.length === 0) return;
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const file = new File([blob], `voice-${Date.now()}.webm`, { type: blob.type });
        setUploading(true);
        try {
          const url = await uploadFile(file);
          const tmp = pushLocal({ type: 'voice', media_url: url, content: '' });
          await sendMessage({ type: 'voice', media_url: url, content: '', reply_to: replyTo?.id }, tmp);
          setReplyTo(null);
        } catch (e) { notify(errMsg(e), 'err'); } finally { setUploading(false); }
        recRef.current = null;
      };
      rec.start();
      const timer = setInterval(() => setRecSec((s) => s + 1), 1000);
      recRef.current = { rec, chunks, stream, timer, started: Date.now() };
      setRecording(true); setRecSec(0);
    } catch (e) { notify('Microphone permission is required for voice messages', 'err'); }
  };
  const stopRec = (cancel = false) => {
    const r = recRef.current;
    if (!r) return;
    if (cancel) { r.rec.onstop = () => r.stream.getTracks().forEach((t) => t.stop()); clearInterval(r.timer); setRecording(false); setRecSec(0); r.rec.stop(); recRef.current = null; return; }
    r.rec.stop();
  };
  useEffect(() => () => { const r = recRef.current; if (r) { clearInterval(r.timer); try { r.rec.stop(); } catch {} r.stream.getTracks().forEach((t) => t.stop()); } }, []);

  /* ---------------------------------------------------------- message actions */
  const react = async (msg: Msg, emoji: string) => {
    setReactFor(null);
    try {
      const r: any = await api.post(`/messages/${msg.id}/react`, { emoji });
      if (r.message) setMessages((p) => p.map((x) => (x.id === msg.id ? r.message : x)));
      else {
        setMessages((p) => p.map((x) => {
          if (x.id !== msg.id) return x;
          const rs = Array.isArray(x.reactions) ? [...x.reactions] : [];
          const idx = rs.findIndex((r2: any) => (r2.user_id ?? r2.userId) === meId && (r2.emoji === emoji));
          if (idx >= 0) rs.splice(idx, 1);
          else { const old = rs.findIndex((r2: any) => (r2.user_id ?? r2.userId) === meId); if (old >= 0) rs.splice(old, 1); rs.push({ emoji, user_id: meId, user: user }); }
          return { ...x, reactions: rs };
        }));
      }
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  const saveEdit = async () => {
    if (!editing) return;
    const v = editText.trim();
    if (!v) return notify('Message cannot be empty', 'err');
    try {
      const r: any = await api.patch(`/messages/${editing.id}`, { content: v });
      const saved = r.message || { ...editing, content: v, edited_at: new Date().toISOString() };
      setMessages((p) => p.map((x) => (x.id === editing.id ? saved : x)));
      setEditing(null); setEditText('');
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  const delMessage = async (msg: Msg, forAll: boolean) => {
    setMenuFor(null);
    if (msg.id < 0) { setMessages((p) => p.filter((x) => x.id !== msg.id)); return; }
    try {
      await api.del(`/messages/${msg.id}${forAll ? '?for_all=1' : ''}`);
      if (forAll) setMessages((p) => p.map((x) => (x.id === msg.id ? { ...x, deleted_for_all: 1, content: '', media_url: null, reactions: [] } : x)));
      else setMessages((p) => p.filter((x) => x.id !== msg.id));
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  const togglePin = async (msg: Msg) => {
    setMenuFor(null);
    try {
      const r: any = await api.post(`/messages/${msg.id}/pin`, {});
      const pinned = r.pinned != null ? !!r.pinned : !msg.pinned;
      setMessages((p) => p.map((x) => (x.id === msg.id ? { ...x, pinned: pinned ? 1 : 0 } : x)));
      notify(pinned ? 'Message pinned' : 'Message unpinned');
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  const copyMsg = async (msg: Msg) => {
    setMenuFor(null);
    try { await navigator.clipboard.writeText(msg.content || msg.media_url || ''); notify('Copied'); } catch { notify('Copy failed', 'err'); }
  };

  const onType = (v: string) => {
    setText(v);
    if (!activeId) return;
    const now = Date.now();
    if (now - typingSentRef.current > 1800) {
      typingSentRef.current = now;
      api.post(`/conversations/${activeId}/typing`, {}).catch(() => {});
    }
  };

  /* ---------------------------------------------------------- conversation settings */
  const toggleMute = async () => {
    if (!conv) return;
    try {
      await api.patch(`/conversations/${activeId}`, { muted: conv.muted ? 0 : 1 });
      setConv((p: any) => ({ ...p, muted: p?.muted ? 0 : 1 }));
      notify(conv.muted ? 'Unmuted' : 'Muted');
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  const leaveGroup = async () => {
    if (!activeId || !window.confirm('Leave this group?')) return;
    try { await api.del(`/conversations/${activeId}/members/${meId}`); notify('Left group'); navigate('/messages'); loadConvs(); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const removeMember = async (uid: number) => {
    if (!activeId || !window.confirm('Remove member from group?')) return;
    try { await api.del(`/conversations/${activeId}/members/${uid}`); setConv((p: any) => ({ ...p, members: (p.members || []).filter((m: any) => (m.user?.id ?? m.id) !== uid) })); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const setRole = async (uid: number, role: string) => {
    try { await api.patch(`/conversations/${activeId}/members/${uid}`, { role }); notify('Role updated'); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const blockUser = async (uid: number) => {
    if (!window.confirm('Block this user? They will no longer be able to message or call you.')) return;
    try { await api.post(`/blocks/${uid}`, {}); notify('User blocked'); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const reportUser = async (uid: number) => {
    const reason = window.prompt('Describe the problem (spam, harassment, etc.):');
    if (!reason) return;
    try { await api.post('/reports', { target_type: 'user', target_id: uid, reason, context: 'messenger' }); notify('Report submitted'); }
    catch (e) { notify(errMsg(e), 'err'); }
  };

  const callUser = async (video: boolean) => {
    const other = convOther(conv, meId);
    if (!other || !call) return notify('Calls are not available', 'err');
    try { await call.startCall(other, video); } catch (e) { notify(errMsg(e), 'err'); }
  };

  const callGroup = async (video: boolean) => {
    if (!conv || !call) return;
    if (conv.muted) return notify('Unmute the group to start a call', 'err');
    try { await call.startCall({ id: conv.id, name: conv.name, group: true }, video, { groupId: conv.id }); } catch (e) { notify(errMsg(e), 'err'); }
  };

  const startDM = async (u: any) => {
    try {
      const r: any = await api.post('/conversations', { user_id: u.id });
      const c = r.conversation || r;
      setNewOpen(false);
      setConvs((p) => (p.some((x) => x.id === c.id) ? p : [c, ...p]));
      openConv(c.id);
    } catch (e) { notify(errMsg(e), 'err'); }
  };

  /* ---------------------------------------------------------- derived */
  const filteredConvs = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return convs;
    return convs.filter((c) => convTitle(c, meId).toLowerCase().includes(s) || String(c.last_message?.content || '').toLowerCase().includes(s));
  }, [convs, q, meId]);

  const pinned = messages.filter((m) => m.pinned && !m.deleted_for_all);
  const visible = useMemo(() => {
    const s = msgSearch.trim().toLowerCase();
    return s ? messages.filter((m) => String(m.content || '').toLowerCase().includes(s)) : messages;
  }, [messages, msgSearch]);

  const other = convOther(conv, meId);
  const online = other && (other.online || other.is_online || other.presence === 'online');
  const typersList = Object.keys(typers).filter((k) => Number(k) !== meId);
  const memberCount = (conv?.members || []).length;

  const fmtTime = (iso: string) => {
    const d = new Date(iso);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const dayLabel = (iso: string) => {
    const d = new Date(iso); const now = new Date();
    if (d.toDateString() === now.toDateString()) return 'Today';
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  };

  return (
    <div className="anim-rise" style={{ display: 'grid', gridTemplateColumns: activeId && window.innerWidth > 820 ? '320px 1fr' : '1fr', gap: 12 }}>
      {/* ---------------- Conversation list ---------------- */}
      <div className="card" style={{ padding: 12, display: activeId && window.innerWidth <= 820 ? 'none' : 'block', maxHeight: 'calc(100vh - 130px)', overflowY: 'auto' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
          <div className="h2" style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="message" size={20} /> Messages</div>
          <button className="btn btn-primary btn-sm" onClick={() => setNewOpen(true)}><Icon name="plus" size={15} /> New</button>
        </div>
        <div style={{ position: 'relative', marginBottom: 10 }}>
          <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--muted)' }}><Icon name="search" size={16} /></span>
          <input className="input" style={{ paddingLeft: 34 }} placeholder="Search conversations..." value={q} onChange={(e) => setQ(e.target.value)} />
        </div>

        {listLoading && <Loading label="Loading chats..." />}
        {listErr && <ErrorBox message={listErr} onRetry={loadConvs} />}
        {!listLoading && !listErr && filteredConvs.length === 0 && (
          <Empty icon="message" title="No conversations yet" text="Start a new chat with anyone on ROMAONE." />
        )}

        {filteredConvs.map((c) => {
          const u = convAvatarUser(c, meId);
          const title = convTitle(c, meId);
          const last = c.last_message;
          const unread = c.unread_count || 0;
          const isOn = u && (u.online || u.is_online || u.presence === 'online');
          const preview = !last ? 'No messages yet' : last.deleted_for_all ? 'Message removed' : last.type === 'voice' ? '🎤 Voice message' : last.type === 'image' ? '📷 Photo' : last.type === 'video' ? '🎬 Video' : last.type === 'document' ? '📎 Document' : last.content;
          return (
            <div key={c.id} className="list-row" style={{ padding: 8, cursor: 'pointer', borderRadius: 14, background: activeId === c.id ? 'rgba(47,139,255,.12)' : undefined }} onClick={() => openConv(c.id)}>
              <div style={{ position: 'relative' }}>
                <Avatar user={u} size={46} />
                {isOn && <span style={{ position: 'absolute', right: -1, bottom: -1, width: 12, height: 12, borderRadius: 99, background: 'var(--green)', border: '2px solid var(--panel)', boxShadow: '0 0 8px var(--green)' }} />}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <strong style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</strong>
                  {c.muted ? <Icon name="mute" size={13} /> : null}
                  {last && <span className="muted" style={{ fontSize: '.7rem' }}>{timeAgo(last.created_at || c.updated_at)}</span>}
                </div>
                <div className="muted" style={{ fontSize: '.8rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {c.is_group ? `${memberCount || c.members?.length || ''} · ` : ''}{preview}
                </div>
              </div>
              {unread > 0 && <span className="badge badge-red">{unread > 99 ? '99+' : unread}</span>}
            </div>
          );
        })}
      </div>

      {/* ---------------- Chat pane ---------------- */}
      {!activeId && window.innerWidth > 820 && (
        <div className="card" style={{ padding: 30, display: 'grid', placeItems: 'center', minHeight: 300 }}>
          <Empty icon="message" title="Select a conversation" text="Pick a chat on the left or start a new one." />
        </div>
      )}

      {activeId && (
        <div className="card" style={{ padding: 0, display: 'flex', flexDirection: 'column', height: 'calc(100vh - 130px)', overflow: 'hidden' }}>
          {/* header */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderBottom: '1px solid var(--line)', flex: 'none' }}>
            <button className="icon-btn" onClick={() => { setActiveId(null); setConv(null); setMessages([]); navigate('/messages'); }} title="Back"><Icon name="back" size={18} /></button>
            <div style={{ position: 'relative' }}>
              <Avatar user={convAvatarUser(conv, meId)} size={40} />
              {online && <span style={{ position: 'absolute', right: -1, bottom: -1, width: 11, height: 11, borderRadius: 99, background: 'var(--green)', border: '2px solid var(--panel)' }} />}
            </div>
            <div style={{ flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={() => (conv?.is_group ? setInfoOpen(true) : other?.id && navigate(`/profile/${other.id}`))}>
              <div style={{ fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{conv ? convTitle(conv, meId) : '...'}</div>
              <div className="muted" style={{ fontSize: '.76rem' }}>
                {typersList.length > 0 ? 'typing…' : conv?.is_group ? `${memberCount} members` : online ? 'Online' : 'Offline'}
              </div>
            </div>
            {!conv?.is_group && other && (
              <>
                <button className="icon-btn" title="Audio call" onClick={() => callUser(false)}><Icon name="phone" size={18} /></button>
                <button className="icon-btn" title="Video call" onClick={() => callUser(true)}><Icon name="video" size={18} /></button>
              </>
            )}
            {conv?.is_group && (
              <>
                <button className="icon-btn" title="Group audio call" onClick={() => callGroup(false)}><Icon name="phone" size={18} /></button>
                <button className="icon-btn" title="Group video call" onClick={() => callGroup(true)}><Icon name="video" size={18} /></button>
                <button className="icon-btn" title="Group info" onClick={() => setInfoOpen(true)}><Icon name="users" size={18} /></button>
              </>
            )}
            <button className="icon-btn" title="Search messages" onClick={() => { setSearchOpen((v) => !v); setMsgSearch(''); }}><Icon name="search" size={18} /></button>
            <button className="icon-btn" title={conv?.muted ? 'Unmute' : 'Mute'} onClick={toggleMute}><Icon name={conv?.muted ? 'mute' : 'bell'} size={18} /></button>
            {pinned.length > 0 && <button className="icon-btn" title="Pinned messages" onClick={() => setPinnedOpen((v) => !v)}><Icon name="pin" size={18} /></button>}
            {other && (
              <button className="icon-btn" title="Block user" onClick={() => blockUser(other.id)}><Icon name="block" size={18} /></button>
            )}
          </div>

          {searchOpen && (
            <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)', display: 'flex', gap: 8 }}>
              <input className="input" autoFocus placeholder="Search in this conversation..." value={msgSearch} onChange={(e) => setMsgSearch(e.target.value)} />
              {msgSearch && <span className="badge badge-blue">{visible.length} found</span>}
            </div>
          )}
          {pinnedOpen && pinned.length > 0 && (
            <div style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)', background: 'rgba(255,209,102,.06)' }}>
              {pinned.map((p) => (
                <div key={p.id} className="muted" style={{ fontSize: '.82rem', marginBottom: 4 }}><Icon name="pin" size={12} /> {p.content || `[${p.type}]`}</div>
              ))}
            </div>
          )}

          {/* messages */}
          <div ref={scrollerRef} style={{ flex: 1, overflowY: 'auto', padding: '14px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
            {msgLoading && <Loading label="Loading messages..." />}
            {msgErr && <ErrorBox message={msgErr} onRetry={() => openConv(activeId, true)} />}
            {!msgLoading && hasMore && (
              <button className="btn btn-ghost btn-sm" style={{ alignSelf: 'center' }} onClick={loadOlder} disabled={loadingMore}>
                {loadingMore ? <Spinner size={15} /> : 'Load older messages'}
              </button>
            )}
            {!msgLoading && !msgErr && visible.length === 0 && (
              <div style={{ margin: 'auto', textAlign: 'center' }} className="muted">
                <Icon name="message" size={34} />
                <div>{msgSearch ? 'No messages match your search' : 'No messages yet. Say hi! 👋'}</div>
              </div>
            )}

            {visible.map((m, i) => {
              const mine = m.mine || m.sender_id === meId;
              const sender = m.user || m.sender || (mine ? user : { name: 'Member', username: 'member' });
              const prev = visible[i - 1];
              const showDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
              const replied = m.reply_to ? messages.find((x) => x.id === m.reply_to || x.id === m.reply_to?.id) : null;
              const reactionList: any[] = Array.isArray(m.reactions) ? m.reactions : [];
              const grouped: Record<string, number> = {};
              reactionList.forEach((r) => { grouped[r.emoji] = (grouped[r.emoji] || 0) + 1; });
              const isDeleted = m.deleted_for_all;
              return (
                <React.Fragment key={m.id}>
                  {showDay && (
                    <div className="muted" style={{ textAlign: 'center', fontSize: '.72rem', margin: '10px 0 4px' }}>
                      <span style={{ padding: '3px 10px', borderRadius: 99, background: 'var(--panel-2)' }}>{dayLabel(m.created_at)}</span>
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 8, flexDirection: mine ? 'row-reverse' : 'row', alignItems: 'flex-end' }}>
                    {!mine && !conv?.is_group && <span style={{ width: 26 }} />}
                    {!mine && conv?.is_group && <Avatar user={sender} size={28} />}
                    <div style={{ maxWidth: '78%', display: 'flex', flexDirection: 'column', alignItems: mine ? 'flex-end' : 'flex-start' }}>
                      {!mine && conv?.is_group && <div className="muted" style={{ fontSize: '.7rem', margin: '0 4px 2px' }}>{sender?.name || sender?.username}</div>}

                      {editing && editing.id === m.id ? (
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input className="input" value={editText} onChange={(e) => setEditText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') setEditing(null); }} autoFocus />
                          <button className="btn btn-primary btn-sm" onClick={saveEdit}>Save</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                        </div>
                      ) : (
                        <div className={`msg-bubble ${mine ? 'msg-mine' : 'msg-other'}`} style={{ position: 'relative' }} onDoubleClick={() => !isDeleted && m.id > 0 && react(m, '❤️')}>
                          {replied && (
                            <div style={{ borderLeft: '3px solid var(--blue)', padding: '3px 8px', marginBottom: 5, fontSize: '.78rem', opacity: 0.85, background: 'rgba(255,255,255,.04)', borderRadius: 6 }}>
                              <strong>{replied.mine ? 'You' : (replied.user?.name || replied.user?.username || 'Member')}</strong>
                              <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{replied.type === 'text' ? replied.content : `[${replied.type}]`}</div>
                            </div>
                          )}
                          {isDeleted ? (
                            <em className="muted"><Icon name="block" size={13} /> This message was removed</em>
                          ) : (
                            <>
                              {(m.type === 'image' || m.type === 'video') && m.media_url && (
                                <div style={{ marginBottom: m.content ? 6 : 0 }}>
                                  {m.type === 'video' ? (
                                    <video src={m.media_url} controls style={{ maxWidth: 260, maxHeight: 300, borderRadius: 12 }} />
                                  ) : (
                                    <a href={m.media_url} target="_blank" rel="noreferrer noopener">
                                      <img src={m.media_url} alt="attachment" style={{ maxWidth: 260, maxHeight: 300, borderRadius: 12, display: 'block' }} />
                                    </a>
                                  )}
                                </div>
                              )}
                              {m.type === 'voice' && m.media_url && (
                                <audio controls src={m.media_url} style={{ maxWidth: 230 }} />
                              )}
                              {m.type === 'document' && m.media_url && (
                                <a href={m.media_url} target="_blank" rel="noreferrer noopener" className="neon-link" style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: m.content ? 4 : 0 }}>
                                  <Icon name="download" size={16} /> {m.content || 'Document'}
                                </a>
                              )}
                              {m.content && m.type !== 'document' && <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{m.content}</div>}
                            </>
                          )}
                          {Object.keys(grouped).length > 0 && (
                            <div style={{ display: 'flex', gap: 4, marginTop: 6, flexWrap: 'wrap' }}>
                              {Object.entries(grouped).map(([e, n]) => (
                                <button key={e} onClick={() => react(m, e)} style={{ background: 'rgba(255,255,255,.08)', border: '1px solid var(--line)', borderRadius: 99, padding: '1px 7px', fontSize: '.76rem', cursor: 'pointer', color: 'inherit' }}>
                                  {e} {n}
                                </button>
                              ))}
                            </div>
                          )}
                          {m.pinned ? <span style={{ position: 'absolute', top: -8, right: mine ? 'auto' : -6, left: mine ? -6 : 'auto', color: 'var(--gold, #ffd166)' }}><Icon name="pin" size={13} /></span> : null}
                        </div>
                      )}

                      {!editing && (
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: '.68rem', marginTop: 2 }} className="muted">
                          <span>{fmtTime(m.created_at)}</span>
                          {m.edited_at && <span>· edited</span>}
                          {mine && (m._failed ? <span style={{ color: 'var(--red)' }}>Failed</span> : m._pending ? <span>Sending…</span> : (m._seen || seenIds._last) ? <span style={{ color: 'var(--blue)' }}>Seen ✓✓</span> : <span>Sent ✓</span>)}
                          {!isDeleted && m.id > 0 && (
                            <span style={{ display: 'flex', gap: 2 }}>
                              <button className="icon-btn" style={{ width: 24, height: 24 }} title="React" onClick={() => setReactFor(m)}><Icon name="heart" size={13} /></button>
                              <button className="icon-btn" style={{ width: 24, height: 24 }} title="Reply" onClick={() => setReplyTo(m)}><Icon name="reply" size={13} /></button>
                              <button className="icon-btn" style={{ width: 24, height: 24 }} title="More" onClick={() => setMenuFor(m)}><Icon name="dots" size={13} /></button>
                            </span>
                          )}
                        </div>
                      )}

                      {reactFor && reactFor.id === m.id && (
                        <div style={{ display: 'flex', gap: 4, marginTop: 4, padding: 4, borderRadius: 12, background: 'var(--panel-2)', border: '1px solid var(--line)' }}>
                          {QUICK_REACTS.map((e) => <button key={e} style={{ background: 'none', border: 'none', fontSize: 18, cursor: 'pointer' }} onClick={() => react(m, e)}>{e}</button>)}
                        </div>
                      )}
                      {menuFor && menuFor.id === m.id && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4, padding: 6, borderRadius: 12, background: 'var(--panel-2)', border: '1px solid var(--line)' }}>
                          <button className="btn btn-ghost btn-sm" onClick={() => copyMsg(m)}><Icon name="list" size={13} /> Copy</button>
                          {m.content && m.type === 'text' && (
                            <button className="btn btn-ghost btn-sm" onClick={() => { setMenuFor(null); setEditing(m); setEditText(m.content || ''); setReplyTo(null); }}><Icon name="edit" size={13} /> Edit</button>
                          )}
                          <button className="btn btn-ghost btn-sm" onClick={() => togglePin(m)}><Icon name="pin" size={13} /> {m.pinned ? 'Unpin' : 'Pin'}</button>
                          <button className="btn btn-ghost btn-sm" onClick={() => delMessage(m, false)}><Icon name="trash" size={13} /> Delete for me</button>
                          {m.mine && <button className="btn btn-danger btn-sm" onClick={() => delMessage(m, true)}><Icon name="trash" size={13} /> Unsend</button>}
                          <button className="btn btn-ghost btn-sm" onClick={() => { setMenuFor(null); const reason = window.prompt('Report this message:'); if (reason) api.post('/reports', { target_type: 'message', target_id: m.id, reason, context: 'messenger' }).then(() => notify('Report submitted')).catch((e) => notify(errMsg(e), 'err')); }}>
                            <Icon name="flag" size={13} /> Report
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                </React.Fragment>
              );
            })}
            {typersList.length > 0 && (
              <div className="muted" style={{ fontSize: '.76rem', marginTop: 4 }}>
                <span style={{ padding: '4px 10px', borderRadius: 99, background: 'var(--panel-2)' }}>
                  {typersList.map((id) => {
                    const mem = (conv?.members || []).find((mm: any) => (mm.user?.id ?? mm.id) === Number(id));
                    const u = mem?.user || mem;
                    return u?.name || u?.username || 'Someone';
                  }).join(', ')} typing<span style={{ display: 'inline-block', animation: 'pulse 1.2s infinite' }}>…</span>
                </span>
              </div>
            )}
            <div ref={listEndRef} />
          </div>

          {/* reply preview */}
          {replyTo && (
            <div style={{ padding: '6px 12px', borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 8, fontSize: '.8rem' }}>
              <Icon name="reply" size={14} />
              <div style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                Replying to <strong>{replyTo.mine ? 'yourself' : (replyTo.user?.name || replyTo.user?.username || 'message')}</strong>: {replyTo.type === 'text' ? replyTo.content : `[${replyTo.type}]`}
              </div>
              <button className="icon-btn" onClick={() => setReplyTo(null)}><Icon name="close" size={14} /></button>
            </div>
          )}

          {/* emoji picker */}
          {emojiOpen && (
            <div style={{ padding: '8px 12px', borderTop: '1px solid var(--line)', display: 'flex', flexWrap: 'wrap', gap: 4 }}>
              {EMOJIS.map((e) => <button key={e} style={{ background: 'none', border: 'none', fontSize: 22, cursor: 'pointer' }} onClick={() => setText((t) => t + e)}>{e}</button>)}
            </div>
          )}

          {/* composer */}
          <div style={{ padding: '8px 12px 12px', borderTop: '1px solid var(--line)', display: 'flex', gap: 6, alignItems: 'flex-end', flex: 'none' }}>
            {recording ? (
              <>
                <span className="badge badge-red" style={{ animation: 'pulse 1s infinite' }}>● REC {fmtDuration(recSec)}</span>
                <span style={{ flex: 1 }} className="muted">Recording voice message…</span>
                <button className="btn btn-ghost btn-sm" onClick={() => stopRec(true)}>Cancel</button>
                <button className="btn btn-green btn-sm" onClick={() => stopRec(false)}><Icon name="send" size={15} /> Send</button>
              </>
            ) : (
              <>
                <button className="icon-btn" title="Emoji" onClick={() => setEmojiOpen((v) => !v)}>😊</button>
                <button className="icon-btn" title="Attach" onClick={() => setAttachOpen((v) => !v)} disabled={uploading}>
                  {uploading ? <Spinner size={17} /> : <Icon name="upload" size={18} />}
                </button>
                <textarea
                  className="input"
                  rows={1}
                  style={{ flex: 1, resize: 'none', maxHeight: 120 }}
                  placeholder="Write a message..."
                  value={text}
                  onChange={(e) => onType(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }}
                />
                {text.trim() ? (
                  <button className="btn btn-primary" onClick={() => submit()} disabled={sending} title="Send">
                    {sending ? <Spinner size={16} /> : <Icon name="send" size={17} />}
                  </button>
                ) : (
                  <button className="icon-btn" style={{ color: 'var(--red)' }} title="Voice message" onClick={startRec}><Icon name="mic" size={19} /></button>
                )}
              </>
            )}
          </div>

          {attachOpen && (
            <div style={{ padding: '0 12px 12px', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-ghost btn-sm" onClick={() => { fileRef.current?.click(); }}><Icon name="image" size={15} /> Photo / Video</button>
              <button className="btn btn-ghost btn-sm" onClick={() => { docRef.current?.click(); }}><Icon name="list" size={15} /> Document</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setAttachOpen(false)}>Close</button>
            </div>
          )}
          <input ref={fileRef} type="file" hidden accept="image/*,video/*" onChange={(e) => { sendAttachment(e.target.files?.[0]); e.target.value = ''; }} />
          <input ref={docRef} type="file" hidden accept=".pdf,.doc,.docx,.txt,.zip,.xls,.xlsx,.ppt,.pptx,audio/*" onChange={(e) => { sendAttachment(e.target.files?.[0], 'document'); e.target.value = ''; }} />
        </div>
      )}

      {newOpen && <NewChatModal meId={meId} onClose={() => setNewOpen(false)} onOpenConv={(id) => { setNewOpen(false); openConv(id); loadConvs(); }} />}

      {/* ---------------- Group info modal ---------------- */}
      {infoOpen && conv?.is_group && (
        <Modal title={`Group info · ${conv.name || 'Group'}`} onClose={() => setInfoOpen(false)}>
          <div style={{ display: 'grid', gap: 10 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <Avatar user={convAvatarUser(conv, meId)} size={56} />
              <div>
                <div style={{ fontWeight: 800 }}>{conv.name}</div>
                <div className="muted" style={{ fontSize: '.8rem' }}>{memberCount} members</div>
              </div>
            </div>
            <div className="divider" />
            <div style={{ fontWeight: 700 }}>Members</div>
            {(conv.members || []).map((mm: any) => {
              const u = mm.user || mm; const uid = u.id ?? mm.user_id; const mrole = mm.role || 'member';
              const iAmAdmin = (conv.members || []).some((m2: any) => (m2.user?.id ?? m2.id) === meId && (m2.role === 'owner' || m2.role === 'admin'));
              return (
                <div key={uid} className="list-row" style={{ padding: 6 }}>
                  <Avatar user={u} size={36} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong>{u.name || fullName(u) || u.username}</strong> <span className="muted">@{u.username}</span>
                  </div>
                  <span className={`badge ${mrole === 'owner' ? 'badge-blue' : mrole === 'admin' ? 'badge-red' : ''}`}>{mrole}</span>
                  {conv.is_group && iAmAdmin && uid !== meId && mrole !== 'owner' && (
                    <select className="input" style={{ width: 'auto', padding: '3px 6px' }} value={mrole} onChange={(e) => setRole(uid, e.target.value)}>
                      <option value="member">member</option>
                      <option value="admin">admin</option>
                    </select>
                  )}
                </div>
              );
            })}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap' }}>
              {conv.owner_id && conv.owner_id !== meId && (
                <button className="btn btn-ghost btn-sm" onClick={() => conv.owner_id && removeMember(meId)} style={{ visibility: 'hidden' }}>.</button>
              )}
              <button className="btn btn-danger btn-sm" onClick={leaveGroup}>Leave group</button>
            </div>
          </div>
        </Modal>
      )}

      {/* ---------------- Report user (DM) ---------------- */}
      {conv && !conv.is_group && other && infoOpen && null}
    </div>
  );
}

/* ---------------------------------------------------------------- New chat / group modal */
function NewChatModal({ meId, onClose, onOpenConv }: { meId: number; onClose: () => void; onOpenConv: (id: number) => void }) {
  const notify = useNotify();
  const [tab, setTab] = useState<'dm' | 'group'>('dm');
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [selected, setSelected] = useState<any[]>([]);
  const [groupName, setGroupName] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (q.trim().length < 2) { setUsers([]); return; }
    setSearching(true);
    const t = setTimeout(async () => {
      try { const r: any = await api.get(`/search?q=${encodeURIComponent(q)}&type=users&limit=15`); setUsers(r.users || []); }
      catch { setUsers([]); } finally { setSearching(false); }
    }, 250);
    return () => clearTimeout(t);
  }, [q]);

  const pick = async (u: any) => {
    if (tab === 'dm') {
      try { const r: any = await api.post('/conversations', { user_id: u.id }); const c = r.conversation || r; onOpenConv(c.id); }
      catch (e) { notify(errMsg(e), 'err'); }
    } else {
      setSelected((p) => (p.some((x) => x.id === u.id) ? p.filter((x) => x.id !== u.id) : [...p, u]));
    }
  };

  const createGroup = async () => {
    if (groupName.trim().length < 2) return notify('Enter a group name', 'err');
    if (selected.length === 0) return notify('Add at least one member', 'err');
    setCreating(true);
    try {
      const r: any = await api.post('/conversations/group', { name: groupName.trim(), member_ids: selected.map((u) => u.id) });
      const c = r.conversation || r;
      notify('Group created');
      onOpenConv(c.id);
    } catch (e) { notify(errMsg(e), 'err'); } finally { setCreating(false); }
  };

  return (
    <Modal title="New message" onClose={onClose}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className={`chip ${tab === 'dm' ? 'chip-active' : ''}`} onClick={() => { setTab('dm'); setSelected([]); }}>Direct chat</button>
          <button className={`chip ${tab === 'group' ? 'chip-active' : ''}`} onClick={() => setTab('group')}>Group chat</button>
        </div>
        {tab === 'group' && (
          <>
            <input className="input" placeholder="Group name" value={groupName} onChange={(e) => setGroupName(e.target.value)} />
            {selected.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {selected.map((u) => (
                  <button key={u.id} className="badge badge-blue" style={{ border: 'none', cursor: 'pointer' }} onClick={() => pick(u)}>
                    {u.name || u.username} ✕
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        <input className="input" placeholder="Search people by name or username..." value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        {searching && <div className="muted" style={{ fontSize: '.8rem' }}><Spinner size={14} /> Searching…</div>}
        {users.filter((u) => u.id !== meId).map((u) => {
          const isSel = selected.some((x) => x.id === u.id);
          return (
            <div key={u.id} className="list-row" style={{ padding: 8, cursor: 'pointer', borderRadius: 12, background: isSel ? 'rgba(47,139,255,.14)' : undefined }} onClick={() => pick(u)}>
              <Avatar user={u} size={40} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong>{u.name || fullName(u) || u.username}</strong> <span className="muted">@{u.username}</span>
              </div>
              {tab === 'group' ? <span className={`badge ${isSel ? 'badge-blue' : ''}`}>{isSel ? 'Added' : 'Add'}</span> : <span className="badge badge-blue">Chat</span>}
            </div>
          );
        })}
        {q.trim().length >= 2 && !searching && users.length === 0 && <div className="muted">No users found.</div>}
        {tab === 'group' && (
          <button className="btn btn-primary" disabled={creating} onClick={createGroup}>
            {creating ? <Spinner size={16} /> : `Create group (${selected.length})`}
          </button>
        )}
      </div>
    </Modal>
  );
}
