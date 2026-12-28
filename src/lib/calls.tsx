import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, errMsg, fmtDuration, fullName } from './api';
import { useAuth, useRoute } from './store';
import { useNotify } from './notify';
import { wsSend, useWs } from './ws';
import { Avatar, Icon, RomiWheel, Spinner } from '../components/ui';

/* ------------------------------------------------------------------ types */
type CallInfo = any;
type PeerState = 'connecting' | 'connecting-media' | 'connected' | 'reconnecting' | 'ended';

type Peer = {
  callId: number;
  userId: number;
  user: any;
  pc: RTCPeerConnection;
  stream: MediaStream | null;
  state: PeerState;
  initiator: boolean;
  pendingIce: RTCIceCandidateInit[];
  hasOffer: boolean;
};

const ICE_URL = '/api/calls/ice';
const RING_TIMEOUT_MS = 45_000;

let cachedIce: { ttl: number; servers: RTCIceServer[] } | null = null;
async function getIce(): Promise<RTCIceServer[]> {
  if (cachedIce && cachedIce.ttl > Date.now()) return cachedIce.servers;
  const r = await api(ICE_URL);
  const servers: RTCIceServer[] = r.iceServers || r.servers || (r.urls ? [{ urls: r.urls }] : []);
  cachedIce = { ttl: Date.now() + 10 * 60_000, servers };
  return servers;
}

type Ring = { call: CallInfo; incoming: boolean; localStream?: MediaStream | null };
type CallCtx = {
  ring: Ring | null;
  peers: Record<number, Peer>;
  micOn: boolean;
  camOn: boolean;
  speakerOn: boolean;
  startCall: (user: any, video: boolean, opts?: { groupId?: number }) => Promise<void>;
  accept: () => Promise<void>;
  decline: () => Promise<void>;
  hangup: (all?: boolean) => Promise<void>;
  toggleMic: () => void;
  toggleCam: () => void;
  toggleSpeaker: () => void;
  switchCamera: () => Promise<void>;
  invite: (userIds: number[]) => Promise<void>;
  removePeer: (userId: number) => Promise<void>;
  reconnect: () => Promise<void>;
  note: string | null;
  peersList: Peer[];
};

export const CallCtx = React.createContext<CallCtx | null>(null);
export function useCall() {
  const c = React.useContext(CallCtx);
  if (!c) throw new Error('useCall must be used inside CallLayer');
  return c;
}

function stopStream(s: MediaStream | null) {
  s?.getTracks().forEach((t) => t.stop());
}

/** Create a peer connection wired to our signaling relay. */
function makePeer(
  callId: number,
  userId: number,
  user: any,
  servers: RTCIceServer[],
  initiator: boolean,
  hooks: {
    onStream: (uid: number, s: MediaStream) => void;
    onState: (uid: number, st: PeerState) => void;
    onIce: (uid: number, c: RTCIceCandidate) => void;
  }
): Peer {
  const pc = new RTCPeerConnection({ iceServers: servers });
  const peer: Peer = { callId, userId, user, pc, stream: null, state: 'connecting', initiator, pendingIce: [], hasOffer: false };
  pc.onicecandidate = (e) => {
    if (e.candidate) wsSend({ type: 'rtc:signal', to: userId, channel: `call:${callId}`, kind: 'ice', data: e.candidate.toJSON() });
  };
  pc.ontrack = (e) => {
    const s = e.streams[0] || new MediaStream([e.track]);
    peer.stream = s;
    hooks.onStream(userId, s);
  };
  pc.onconnectionstatechange = () => {
    const st = pc.connectionState;
    if (st === 'connected') {
      peer.state = 'connected';
      peer.pendingIce.splice(0).forEach((c) => pc.addIceCandidate(c).catch(() => {}));
      hooks.onState(userId, 'connected');
    } else if (st === 'disconnected' || st === 'failed') {
      peer.state = st === 'failed' ? 'reconnecting' : 'connecting';
      hooks.onState(userId, peer.state);
    }
  };
  return peer;
}

function PeerTile({
  peer,
  micOn,
  localStream,
  selfUser,
}: {
  peer?: Peer;
  micOn: boolean;
  localStream: MediaStream | null;
  selfUser: any;
}) {
  const vref = useRef<HTMLVideoElement>(null);
  const aref = useRef<HTMLAudioElement>(null);
  const hasVideo = !!(peer?.stream && peer.stream.getVideoTracks().length > 0);
  useEffect(() => {
    const el = peer ? vref.current : null;
    if (el && peer?.stream) {
      el.srcObject = peer.stream;
      el.play().catch(() => {});
    }
  }, [peer?.stream]);
  if (!peer) {
    return (
      <div className="battle-pane relative">
        <div className="flex h-full flex-col items-center justify-center gap-2">
          <Avatar user={selfUser} size={74} />
          <p className="text-sm font-bold">{selfUser?.first_name} (You)</p>
        </div>
        {localStream && localStream.getVideoTracks().length > 0 && (
          <video ref={vref} src-object={undefined} {...({ 'data-local': '1' } as any)} className="absolute inset-0 h-full w-full object-cover" style={{ transform: 'scaleX(-1)' }} autoPlay playsInline muted />
        )}
      </div>
    );
  }
  return (
    <div className="battle-pane relative">
      <video ref={vref} autoPlay playsInline muted={false} className={hasVideo ? 'video-el' : 'hidden'} />
      {!hasVideo && <audio ref={aref} autoPlay />}
      {!hasVideo && (
        <div className="flex h-full flex-col items-center justify-center gap-2">
          <Avatar user={peer.user} size={74} />
        </div>
      )}
      <div className="absolute bottom-2 left-2 right-2 flex items-center gap-2 text-xs font-semibold text-white drop-shadow">
        <span className="chip">{peer.state === 'connected' ? 'Connected' : peer.state === 'reconnecting' ? 'Reconnecting...' : peer.state === 'connecting-media' ? 'Ringing / connecting...' : peer.state === 'ended' ? 'Ended' : peer.state}</span>
        <span className="truncate">{fullName(peer.user)}</span>
      </div>
    </div>
  );
}

export function CallLayer({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const notify = useNotify();
  const { navigate } = useRoute();
  const videoRef = React.useRef<HTMLVideoElement>(null);

  const [peers, setPeers] = useState<Record<number, Peer>>({});
  const [ring, setRing] = useState<Ring | null>(null);
  const [micOn, setMicOn] = useState(true);
  const [camOn, setCamOn] = useState(true);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0); // ms of the whole session timer
  const [sessionVideo, setSessionVideo] = useState(false);

  const peersRef = useRef<Record<number, Peer>>({});
  const ringRef = useRef<Ring | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const serverStartAtRef = useRef(0);
  const sessionActiveRef = useRef(false);
  const startedAtRef = useRef(0);
  const videoModeRef = useRef(false);
  ringRef.current = ring;
  peersRef.current = peers;
  sessionActiveRef.current = Object.keys(peers).length > 0 || !!ring;

  const setPeer = (p: Peer) => {
    const next = { ...peersRef.current, [p.userId]: p };
    peersRef.current = next;
    setPeers(next);
  };
  const patchPeer = (uid: number, patch: Partial<Peer>) => {
    const cur = peersRef.current[uid];
    if (!cur) return;
    const next = { ...peersRef.current, [uid]: { ...cur, ...patch } };
    peersRef.current = next;
    setPeers(next);
  };
  const dropPeer = (uid: number) => {
    const cur = peersRef.current[uid];
    cur?.pc.close();
    if (!cur) return;
    const next = { ...peersRef.current };
    delete next[uid];
    peersRef.current = next;
    setPeers(next);
  };

  const hooks = {
    onStream: (uid: number, s: MediaStream) => patchPeer(uid, { stream: s }),
    onState: (uid: number, st: PeerState) => patchPeer(uid, { state: st }),
    onIce: () => {},
  };

  const addLocalTracks = (peer: Peer) => {
    const ls = localStreamRef.current;
    if (!ls) return;
    ls.getTracks().forEach((t) => {
      if (!peer.pc.getSenders().some((s) => s.track === t)) peer.pc.addTrack(t, ls);
    });
  };

  const getLocal = async (wantVideo: boolean): Promise<MediaStream | null> => {
    const cur = localStreamRef.current;
    if (cur) {
      const hasV = cur.getVideoTracks().length > 0;
      if (wantVideo && !hasV) {
        try {
          const add = await navigator.mediaDevices.getUserMedia({ video: true });
          add.getVideoTracks().forEach((t) => {
            cur.addTrack(t);
            Object.values(peersRef.current).forEach((p) => p.pc.addTrack(t, cur));
          });
        } catch {
          setNote('Camera unavailable — continuing with audio only.');
        }
      }
      return cur;
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: wantVideo });
      localStreamRef.current = s;
      return s;
    } catch (e: any) {
      if (wantVideo) {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          localStreamRef.current = s;
          setNote('Camera unavailable — continuing with audio only.');
          return s;
        } catch {
          /* fallthrough */
        }
      }
      throw new Error(e?.name === 'NotAllowedError' ? 'Microphone permission is required for calls.' : 'No microphone or camera found.');
    }
  };

  const cleanupAll = (reason?: string) => {
    Object.keys(peersRef.current).forEach((k) => peersRef.current[Number(k)]?.pc.close());
    peersRef.current = {};
    setPeers({});
    setRing(null);
    stopStream(localStreamRef.current);
    localStreamRef.current = null;
    setElapsed(0);
    startedAtRef.current = 0;
    serverStartAtRef.current = 0;
    sessionVideo && setSessionVideo(false);
    videoModeRef.current = false;
    setNote(reason || null);
  };

  /* --------------------------------------------------------- signaling in */
  useWs((msg: any) => {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'call:incoming': {
        const call = msg.call;
        if (!call) break;
        if (sessionActiveRef.current) {
          // already busy → auto decline
          api(`/calls/${call.id}/decline`, { method: 'POST', body: {} }).catch(() => {});
          break;
        }
        setRing({ call, incoming: true });
        break;
      }
      case 'call:created': {
        // server echoes created/updated call info for the caller
        if (ringRef.current && msg.call?.id === ringRef.current.call.id) {
          setRing({ ...ringRef.current, call: { ...ringRef.current.call, ...msg.call } });
        }
        break;
      }
      case 'rtc:signal': {
        if (msg.kind === 'offer' || msg.kind === 'answer' || msg.kind === 'ice') {
          void handleSignal(msg).catch((e) => console.error('signal error', e));
        } else if (msg.kind === 'leave') {
          const uid = Number(msg.from);
          if (peersRef.current[uid]) {
            dropPeer(uid);
            if (Object.keys(peersRef.current).length === 0) cleanupAll();
          }
        }
        break;
      }
      case 'call:accepted': {
        const call = msg.call;
        if (!call) break;
        const callerId = call.caller_id || call.started_by || call.from_user_id;
        if (ringRef.current && msg.call?.id === ringRef.current.call.id) {
          setRing({ ...ringRef.current, call: { ...ringRef.current.call, ...call } });
        }
        void (async () => {
          try {
            const servers = await getIce();
            const partners: any[] = call.participants || [];
            const uid = Number(call.user_id || call.peer_id || call.callee_id || 0);
            const targetUid = uid || (callerId && Number(callerId) !== user?.id ? Number(callerId) : 0);
            if (!targetUid) return;
            if (peersRef.current[targetUid]) return;
            const peer = makePeer(call.id, targetUid, { first_name: call.peer_name || 'Peer', id: targetUid }, servers, true, hooks);
            setPeer(peer);
            const ls = await getLocal(videoModeRef.current || !!call.is_video || call.type === 'video');
            addLocalTracks(peer);
            const offer = await peer.pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
            await peer.pc.setLocalDescription(offer);
            wsSend({ type: 'rtc:signal', to: targetUid, channel: `call:${call.id}`, kind: 'offer', data: offer });
            setRing((r) => (r ? { ...r, call: { ...r.call, ...call } } : r));
          } catch (e) {
            notify(errMsg(e), 'err');
          }
        })();
        break;
      }
      case 'call:ended': {
        notify('Call ended');
        cleanupAll();
        break;
      }
      case 'call:declined': {
        notify('Call declined', 'info');
        cleanupAll();
        break;
      }
      case 'call:removed': {
        if (msg.user_id) {
          dropPeer(Number(msg.user_id));
          if (Object.keys(peersRef.current).length === 0) cleanupAll();
        }
        break;
      }
      default:
        break;
    }
  }, [user?.id]);

  const handleSignal = async (msg: any) => {
    const uid = Number(msg.from);
    const channel = msg.channel || '';
    const callId = Number(channel.replace('call:', '')) || ringRef.current?.call?.id || 0;
    try {
      if (msg.kind === 'offer') {
        const existed = !!peersRef.current[uid];
        if (!existed) {
          // Incoming offer: ensure we already accepted (we accepted via UI). If somehow not accepted, decline politely.
          if (!localStreamRef.current) {
            const call = ringRef.current?.call;
            if (call) {
              await acceptInternal();
            } else {
              return;
            }
          }
          const servers = await getIce();
          const peer = makePeer(callId, uid, msg.data?.name ? { first_name: msg.data.name } : { first_name: 'Peer' }, servers, false, hooks);
          setPeer(peer);
          addLocalTracks(peer);
          await peer.pc.setRemoteDescription(msg.data);
          peer.hasOffer = true;
          peer.pendingIce.splice(0).forEach((c) => peer.pc.addIceCandidate(c).catch(() => {}));
          const ans = await peer.pc.createAnswer();
          await peer.pc.setLocalDescription(ans);
          wsSend({ type: 'rtc:signal', to: uid, channel, kind: 'answer', data: ans });
        }
      } else if (msg.kind === 'answer') {
        const peer = peersRef.current[uid];
        if (peer && peer.pc.signalingState === 'have-local-offer') {
          await peer.pc.setRemoteDescription(msg.data);
          peer.pendingIce.splice(0).forEach((c) => peer.pc.addIceCandidate(c).catch(() => {}));
        }
      } else if (msg.kind === 'ice') {
        const peer = peersRef.current[uid];
        if (!peer) return;
        if (peer.pc.remoteDescription && peer.hasOffer) peer.pc.addIceCandidate(msg.data).catch(() => {});
        else peer.pendingIce.push(msg.data);
      }
    } catch (e) {
      console.error('RTC signal error', e);
    }
  };

  /* ------------------------------------------------------------ controls */
  const startCall = async (target: any, video: boolean, opts?: { groupId?: number }) => {
    try {
      if (sessionActiveRef.current) {
        notify('You are already in a call.', 'info');
        return;
      }
      setNote(null);
      videoModeRef.current = video;
      setCamOn(true);
      setMicOn(true);
      setSpeakerOn(true);
      const ls = await getLocal(video);
      setSessionVideo(video);
      const body: any = { user_id: target.id, video, type: video ? 'video' : 'audio' };
      if (opts?.groupId) body.group_id = opts.groupId;
      const r = await api('/calls/start', { method: 'POST', body });
      const call = r.call || r;
      if (!call?.id) throw new Error('Could not start the call.');
      startedAtRef.current = Date.now();
      serverStartAtRef.current = call.started_at ? new Date(call.started_at).getTime() || Date.now() : Date.now();
      setRing({ call, incoming: false, localStream: ls });
    } catch (e) {
      cleanupAll();
      notify(errMsg(e), 'err');
    }
  };

  const acceptInternal = async () => {
    const r = ringRef.current;
    if (!r) return;
    const call = r.call;
    const video = !!(call.is_video || call.type === 'video' || call.video);
    videoModeRef.current = video;
    const ls = await getLocal(video);
    setSessionVideo(video);
    const res = await api(`/calls/${call.id}/accept`, { method: 'POST', body: { user: { name: fullName(user) } } });
    startedAtRef.current = Date.now();
    serverStartAtRef.current = call.started_at ? new Date(call.started_at).getTime() || Date.now() : Date.now();
    const callerId = Number(res?.call?.caller_id || call.caller_id || call.started_by || 0);
    setRing({ call: { ...call, ...(res?.call || {}) }, incoming: false, localStream: ls });
    if (!callerId || callerId === user?.id) return;
    const servers = await getIce();
    const peer = makePeer(call.id, callerId, call.caller || call.from || { first_name: 'Caller' }, servers, true, hooks);
    setPeer(peer);
    addLocalTracks(peer);
    const offer = await peer.pc.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
    await peer.pc.setLocalDescription(offer);
    wsSend({ type: 'rtc:signal', to: callerId, channel: `call:${call.id}`, kind: 'offer', data: offer });
  };

  const accept = async () => {
    try {
      setNote(null);
      await acceptInternal();
    } catch (e) {
      notify(errMsg(e), 'err');
      cleanupAll();
    }
  };

  const decline = async () => {
    const r = ringRef.current;
    if (!r) return;
    try {
      await api(`/calls/${r.call.id}/decline`, { method: 'POST', body: {} });
    } catch {
      /* already ended */
    }
    cleanupAll();
  };

  const hangup = async (all = true) => {
    const callId = ringRef.current?.call?.id || Object.values(peersRef.current)[0]?.callId;
    Object.values(peersRef.current).forEach((p) => {
      wsSend({ type: 'rtc:signal', to: p.userId, channel: `call:${p.callId}`, kind: 'leave', data: {} });
    });
    if (callId) {
      try {
        // Only the call initiator ends it for everyone; guests leave instead.
        const call = ringRef.current?.call;
        const isInitiator = call ? Number(call.caller_id || call.started_by) === user?.id : true;
        if (isInitiator && all) await api(`/calls/${callId}/end`, { method: 'POST', body: {} });
      } catch {
        /* ignore */
      }
    }
    cleanupAll();
  };

  const toggleMic = () => {
    const ls = localStreamRef.current;
    if (!ls) return;
    const next = !micOn;
    ls.getAudioTracks().forEach((t) => (t.enabled = next));
    setMicOn(next);
  };

  const toggleCam = () => {
    const ls = localStreamRef.current;
    if (!ls) return;
    const tracks = ls.getVideoTracks();
    if (tracks.length === 0) {
      notify('No camera in this call.', 'info');
      return;
    }
    const next = !camOn;
    tracks.forEach((t) => (t.enabled = next));
    setCamOn(next);
  };

  const toggleSpeaker = () => {
    setSpeakerOn((s) => !s);
    Object.values(peersRef.current).forEach((p) => {
      const v = document.querySelectorAll('video');
      v.forEach((el) => ((el as HTMLVideoElement).muted = speakerOn));
    });
  };

  const switchCamera = async () => {
    const ls = localStreamRef.current;
    if (!ls) return;
    const vt = ls.getVideoTracks()[0];
    if (!vt) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const cams = devices.filter((d) => d.kind === 'videoinput');
      if (cams.length < 2) {
        notify('Only one camera available.', 'info');
        return;
      }
      const cur = cams.findIndex((d) => d.deviceId === vt.getSettings().deviceId);
      const next = cams[(cur + 1) % cams.length];
      const ns = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: next.deviceId } } });
      const ntrack = ns.getVideoTracks()[0];
      ls.removeTrack(vt);
      vt.stop();
      ls.addTrack(ntrack);
      Object.values(peersRef.current).forEach((p) => {
        const sender = p.pc.getSenders().find((s) => s.track === vt || s.track === null || s.track?.kind === 'video');
        if (sender) sender.replaceTrack(ntrack).catch(() => {});
      });
      notify('Camera switched');
    } catch (e) {
      notify('Could not switch camera', 'err');
    }
  };

  const invite = async (userIds: number[]) => {
    const callId = ringRef.current?.call?.id || Object.values(peersRef.current)[0]?.callId;
    if (!callId) return;
    try {
      for (const id of userIds) await api(`/calls/${callId}/invite`, { method: 'POST', body: { user_id: id } });
      notify('Invitation sent');
    } catch (e) {
      notify(errMsg(e), 'err');
    }
  };

  const removePeer = async (uid: number) => {
    const callId = peersRef.current[uid]?.callId;
    dropPeer(uid);
    if (callId) {
      try {
        await api(`/calls/${callId}/participants/${uid}/remove`, { method: 'POST', body: {} });
      } catch (e) {
        notify(errMsg(e), 'err');
      }
    }
  };

  const reconnect = async () => {
    Object.values(peersRef.current).forEach((p) => {
      try {
        p.pc.restartIce?.();
        p.state = 'connecting';
      } catch {
        /* ignore */
      }
    });
    setPeers({ ...peersRef.current });
  };

  /* ------------------------------------------------------------- timers */
  useEffect(() => {
    if (!sessionActiveRef.current && Object.keys(peers).length === 0 && !ring) return;
    const t = setInterval(() => {
      const base = startedAtRef.current || serverStartAtRef.current;
      if (base) setElapsed(Date.now() - base);
    }, 500);
    return () => clearInterval(t);
  }, [ring, peers]);

  // Ring timeout
  useEffect(() => {
    if (!ring || peers && Object.keys(peers).length > 0) return;
    if (!ring.incoming) {
      const t = setTimeout(() => {
        if (Object.keys(peersRef.current).length === 0) {
          notify('No answer', 'info');
          hangup().catch(() => {});
        }
      }, RING_TIMEOUT_MS);
      return () => clearTimeout(t);
    }
  }, [ring?.call?.id, ring?.incoming]);

  // Clean up if user logs out
  useEffect(() => {
    if (!user) cleanupAll();
  }, [user?.id]);

  const peerList = Object.values(peers);
  const isAnswered = peerList.length > 0 && peerList.some((p) => p.state === 'connected' || p.state === 'connecting' || p.state === 'connecting-media');
  const connected = peerList.some((p) => p.state === 'connected');

  const localVideoEl = (
    <video
      ref={(el) => {
        if (el && localStreamRef.current && el.srcObject !== localStreamRef.current) {
          el.srcObject = localStreamRef.current;
          el.play().catch(() => {});
        }
      }}
      autoPlay
      playsInline
      muted
      className={localStreamRef.current && localStreamRef.current.getVideoTracks().length > 0 && camOn ? 'video-el' : 'hidden'}
      style={{ transform: 'scaleX(-1)' }}
    />
  );

  const ctx: CallCtx = {
    ring,
    peers,
    micOn,
    camOn,
    speakerOn,
    startCall,
    accept,
    decline,
    hangup,
    toggleMic,
    toggleCam,
    toggleSpeaker,
    switchCamera,
    invite,
    removePeer,
    reconnect,
    note,
    peersList: peerList,
  };

  const call = ring?.call;
  const other = call?.peer || call?.caller || call?.from || call?.other || call?.user || {};
  const titleName = other?.first_name ? fullName(other) : call?.peer_name || (call?.title || 'ROMAONE Call');
  const showCallScreen = !!ring && (!ring.incoming || isAnswered);

  return (
    <CallCtx.Provider value={ctx}>
      {children}

      {/* ---------------- Incoming ring ---------------- */}
      {ring && ring.incoming && !isAnswered && (
        <div className="overlay" style={{ zIndex: 90 }}>
          <div className="overlay-card anim-pop glow-blue" style={{ width: 'min(360px, 92vw)' }}>
            <div className="flex flex-col items-center gap-3 text-center">
              <RomiWheel size={56} spin />
              <p className="faint text-xs uppercase tracking-widest">{call?.is_video || call?.type === 'video' || call?.video ? 'Incoming video call' : 'Incoming audio call'}</p>
              <Avatar user={other?.id ? other : { first_name: titleName, username: '' }} size={86} />
              <h3 className="h2">{titleName}</h3>
              <p className="muted text-sm">@{other?.username || call?.peer_username || 'romaone'}</p>
              {call?.group_name && <p className="badge badge-blue">Group: {call.group_name}</p>}
              <div className="mt-2 flex w-full gap-2">
                <button className="btn btn-danger flex-1" onClick={() => decline()}>
                  <Icon name="close" size={17} /> Decline
                </button>
                <button className="btn btn-green flex-1" onClick={() => accept()}>
                  <Icon name={call?.is_video || call?.type === 'video' || call?.video ? 'video' : 'phone'} size={17} /> Accept
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- Active call screen ---------------- */}
      {showCallScreen && call && (
        <div className="overlay" style={{ zIndex: 85, padding: 0 }}>
          <div className="flex h-full w-full flex-col" style={{ background: 'var(--bg)' }}>
            {/* header */}
            <div className="glass flex items-center gap-3 p-3">
              <RomiWheel size={30} spin={false} />
              <div className="min-w-0">
                <p className="truncate text-sm font-bold">{titleName}</p>
                <p className="flex items-center gap-1 text-[11px]" style={{ color: connected ? 'var(--green)' : 'var(--yellow)' }}>
                  <span className="live-dot" style={{ background: connected ? 'var(--green)' : 'var(--yellow)' }} />
                  {connected ? `Connected · ${fmtDuration(Math.floor(elapsed / 1000))}` : peerList.length === 0 ? `Ringing… ${fmtDuration(Math.floor(elapsed / 1000))}` : 'Connecting…'}
                  {!speakerOn && <span className="faint">· Speaker off</span>}
                </p>
              </div>
              <button className="btn btn-sm btn-ghost ml-auto" onClick={() => navigate(`/profile/${other?.id || ''}`)}>Profile</button>
            </div>

            {/* grid */}
            <div className="flex-1 overflow-y-auto p-3">
              {note && <div className="mb-2 rounded-xl px-3 py-2 text-xs" style={{ background: 'rgba(255,196,0,.12)', color: 'var(--yellow)' }}>{note}</div>}
              <div className={peerList.length > 1 ? 'grid grid-cols-2 gap-2' : 'grid grid-cols-1 gap-2'}>
                <PeerTile
                  peer={peerList[0]}
                  micOn={micOn}
                  localStream={localStreamRef.current}
                  selfUser={user}
                />
                {peerList.slice(1).map((p) => (
                  <PeerTile key={p.userId} peer={p} micOn={micOn} localStream={null} selfUser={user} />
                ))}
              </div>
              {peerList.length === 0 && (
                <div className="mt-3 flex justify-center">
                  <Spinner />
                </div>
              )}
              {peerList.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {peerList.map((p) => (
                    <span key={p.userId} className="chip">
                      <Avatar user={p.user} size={18} /> {fullName(p.user)} · {p.state}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* self preview */}
            <div className="pointer-events-none absolute bottom-28 right-4 h-32 w-24 overflow-hidden rounded-2xl border border-white/15 bg-black/60 shadow-lg">
              {localVideoEl}
              {(!localStreamRef.current || localStreamRef.current.getVideoTracks().length === 0 || !camOn) && (
                <div className="flex h-full items-center justify-center"><Avatar user={user} size={40} /></div>
              )}
            </div>

            {/* bottom controls */}
            <div className="glass pb-safe flex items-center justify-center gap-2 p-3">
              <button className={`icon-btn ${micOn ? '' : 'btn-danger'}`} title={micOn ? 'Mute' : 'Unmute'} onClick={() => toggleMic()} style={{ width: 48, height: 48 }}>
                <Icon name={micOn ? 'mic' : 'mute'} size={20} />
              </button>
              <button className={`icon-btn ${camOn ? '' : 'btn-danger'}`} title={camOn ? 'Camera off' : 'Camera on'} onClick={() => toggleCam()} style={{ width: 48, height: 48 }}>
                <Icon name="video" size={20} />
              </button>
              <button className={`icon-btn ${speakerOn ? '' : 'btn-danger'}`} title="Speaker" onClick={() => toggleSpeaker()} style={{ width: 48, height: 48 }}>
                <Icon name="volume" size={20} />
              </button>
              <button className="icon-btn" title="Switch camera" onClick={() => switchCamera()} style={{ width: 48, height: 48 }}>
                <Icon name="refresh" size={20} />
              </button>
              <button className="icon-btn" title="Reconnect" onClick={() => reconnect()} style={{ width: 48, height: 48 }}>
                <Icon name="globe" size={20} />
              </button>
              <button className="btn btn-danger" onClick={() => hangup()} style={{ height: 48 }}>
                <Icon name="phone" size={18} /> End Call
              </button>
            </div>
          </div>
        </div>
      )}
    </CallCtx.Provider>
  );
}

/* ---------------------------------------------------------------- call history page widget */
export function CallHistoryList({ compact = false }: { compact?: boolean }) {
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const call = useCall();
  const { navigate } = useRoute();
  const notify = useNotify();

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const r = await api('/calls/history');
      setRows(r.calls || r.history || []);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) return <div className="flex justify-center py-3"><Spinner size={18} /></div>;
  if (err) return <p className="faint text-xs">{err}</p>;
  if (rows.length === 0) return <p className="muted text-sm">No calls yet.</p>;

  const list = compact ? rows.slice(0, 3) : rows;
  return (
    <div className="flex flex-col gap-2">
      {list.map((c) => {
        const other = c.other || c.peer || c.user || {};
        const isVideo = !!(c.is_video || c.type === 'video' || c.video);
        const status = c.status || c.direction || 'ended';
        return (
          <div key={c.id} className="list-row">
            <Avatar user={other} size={32} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{fullName(other) || c.peer_name || 'Call'}</p>
              <p className="faint text-[11px]">
                {status} · {isVideo ? 'Video' : 'Audio'} · {c.created_at ? new Date(c.created_at).toLocaleString() : ''}
                {(c.duration_seconds || c.duration) ? ` · ${fmtDuration(Number(c.duration_seconds || c.duration))}` : ''}
              </p>
            </div>
            {other?.id && (
              <button className="btn btn-sm btn-ghost" onClick={() => call.startCall(other, isVideo).catch((e) => notify(errMsg(e), 'err'))}>
                <Icon name={isVideo ? 'video' : 'phone'} size={15} /> Call again
              </button>
            )}
          </div>
        );
      })}
      {compact && (
        <button className="btn btn-sm btn-ghost" onClick={() => navigate('/settings?tab=calls')}>Call history</button>
      )}
    </div>
  );
}
