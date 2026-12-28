import React, { useCallback, useEffect, useState } from 'react';
import { api, errMsg, fmtNum } from '../lib/api';
import { useRoute } from '../lib/store';
import { Avatar, Empty, ErrorBox, Icon, Loading, RomiWheel, Spinner } from '../components/ui';

const CATS: [string, string, string][] = [
  ['streamers', 'Top Streamers', 'live'],
  ['viewers', 'Top LIVE Viewers', 'eye'],
  ['gifters', 'Top Gift Senders', 'gift'],
  ['receivers', 'Top Gift Receivers', 'coin'],
  ['battle_winners', 'Top Battle Winners', 'swords'],
  ['video_creators', 'Top Video Creators', 'video'],
  ['popular', 'Top Popular Users', 'trending'],
];
const PERIODS: [string, string][] = [['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['all', 'All Time']];

const MEDAL = ['#ffd166', '#cbd5e1', '#f59e0b'];

export default function Rankings() {
  const { navigate } = useRoute();
  const [cat, setCat] = useState('streamers');
  const [period, setPeriod] = useState('all');
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  const load = useCallback(async (c: string, p: string) => {
    setLoading(true); setErr('');
    try {
      const r: any = await api.get(`/rankings?category=${encodeURIComponent(c)}&period=${encodeURIComponent(p)}`);
      const list = r.rows || r.rankings || r.items || r.leaderboard || (Array.isArray(r) ? r : []);
      setRows(Array.isArray(list) ? list : []);
    } catch (e) { setErr(errMsg(e)); setRows([]); } finally { setLoading(false); }
  }, []);

  useEffect(() => { load(cat, period); }, [cat, period, load]);

  const userOf = (r: any) => r.user || r.actor || r;
  const pointsOf = (r: any) => r.points ?? r.score ?? r.value ?? r.total ?? r.total_points ?? 0;
  const statOf = (r: any) => {
    if (r.stats_text) return r.stats_text;
    if (r.videos_count != null) return `${fmtNum(r.videos_count)} videos`;
    if (r.wins != null) return `${fmtNum(r.wins)} wins`;
    if (r.gifts_received != null) return `${fmtNum(r.gifts_received)} gifts received`;
    if (r.gifts_sent != null) return `${fmtNum(r.gifts_sent)} gifts sent`;
    if (r.viewers_count != null) return `${fmtNum(r.viewers_count)} viewers`;
    if (r.streams_count != null) return `${fmtNum(r.streams_count)} streams`;
    if (r.likes_count != null) return `${fmtNum(r.likes_count)} likes`;
    return '';
  };

  const [top1, top2, top3] = rows.slice(0, 3);
  const rest = rows.slice(3);

  const Podium = ({ r, place }: { r: any; place: 1 | 2 | 3 }) => {
    if (!r) return null;
    const u = userOf(r);
    const h = place === 1 ? 132 : place === 2 ? 104 : 88;
    return (
      <div
        onClick={() => u.id && navigate(`/profile/${u.id}`)}
        style={{
          cursor: 'pointer', textAlign: 'center', flex: '1 1 0', maxWidth: 190, padding: '10px 8px 0',
          borderRadius: 18, background: `linear-gradient(180deg, rgba(0,0,0,0) 0%, ${MEDAL[place - 1]}22 100%)`,
          animation: `fadeUp .5s ${0.08 * place}s both`,
        }}
      >
        <div style={{ position: 'relative', display: 'inline-block' }}>
          <Avatar user={u} size={place === 1 ? 82 : 66} />
          <span style={{ position: 'absolute', top: -8, right: -10, fontSize: place === 1 ? 26 : 21 }}>{place === 1 ? '👑' : place === 2 ? '🥈' : '🥉'}</span>
        </div>
        <div style={{ fontWeight: 800, marginTop: 6, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{u.name || u.full_name || u.username}</div>
        <div className="muted" style={{ fontSize: '.78rem' }}>@{u.username || 'user'}</div>
        <div style={{ display: 'flex', gap: 6, justifyContent: 'center', marginTop: 4, flexWrap: 'wrap' }}>
          {u.creator_level != null && <span className="badge badge-blue">Lv {u.creator_level}</span>}
          {u.gifter_level != null && <span className="badge">G{ u.gifter_level}</span>}
        </div>
        <div style={{ fontSize: '1.15rem', fontWeight: 900, color: MEDAL[place - 1], textShadow: `0 0 18px ${MEDAL[place - 1]}88`, marginTop: 6 }}>{fmtNum(pointsOf(r))}</div>
        <div className="muted" style={{ fontSize: '.74rem', marginBottom: 8 }}>{statOf(r)}</div>
        <div style={{
          height: h, width: '100%', borderRadius: '16px 16px 0 0',
          background: `linear-gradient(180deg, ${MEDAL[place - 1]}55, ${MEDAL[place - 1]}0c)`,
          display: 'grid', placeItems: 'center', fontSize: 38, fontWeight: 900, color: MEDAL[place - 1],
          boxShadow: `0 -4px 28px ${MEDAL[place - 1]}44`,
        }}>
          {place}
        </div>
      </div>
    );
  };

  return (
    <div className="anim-rise">
      <div className="card" style={{ padding: 16, marginBottom: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <RomiWheel size={30} />
          <div style={{ flex: 1 }}>
            <h2 className="h2" style={{ margin: 0 }}>Rankings</h2>
            <div className="muted" style={{ fontSize: '.84rem' }}>Calculated automatically from real ROMAONE activity.</div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
          {CATS.map(([k, label, icon]) => (
            <button key={k} className={`chip ${cat === k ? 'chip-active' : ''}`} onClick={() => setCat(k)}>
              <Icon name={icon} size={15} /> {label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {PERIODS.map(([k, label]) => (
            <button key={k} className={`chip ${period === k ? 'chip-active' : ''}`} onClick={() => setPeriod(k)}>{label}</button>
          ))}
        </div>
      </div>

      {loading && <Loading label="Calculating rankings..." />}
      {err && <ErrorBox message={err} onRetry={() => load(cat, period)} />}

      {!loading && !err && rows.length === 0 && (
        <Empty icon="trophy" title="No ranking data yet" text="Rankings appear automatically once users stream, send gifts, win battles or post videos." />
      )}

      {!loading && !err && rows.length > 0 && (
        <>
          <div className="card" style={{ padding: '18px 12px 0', marginBottom: 12, background: 'linear-gradient(180deg, rgba(47,139,255,.10), rgba(0,229,141,.05))' }}>
            <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'center', gap: 4 }}>
              <Podium r={top2} place={2} />
              <Podium r={top1} place={1} />
              <Podium r={top3} place={3} />
            </div>
          </div>

          <div className="card" style={{ padding: 10 }}>
            {rest.map((r: any, i: number) => {
              const u = userOf(r);
              const pos = r.position ?? r.rank_position ?? i + 4;
              return (
                <div key={u.id ?? i} className="list-row" style={{ cursor: 'pointer' }} onClick={() => u.id && navigate(`/profile/${u.id}`)}>
                  <div style={{ width: 30, textAlign: 'center', fontWeight: 800 }} className="muted">{pos}</div>
                  <Avatar user={u} size={40} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700 }}>{u.name || u.full_name || u.username} <span className="muted" style={{ fontWeight: 400, fontSize: '.8rem' }}>@{u.username || 'user'}</span></div>
                    <div className="muted" style={{ fontSize: '.78rem' }}>
                      {statOf(r) || 'Member'}
                    </div>
                  </div>
                  {u.creator_level != null && <span className="badge badge-blue">Lv {u.creator_level}</span>}
                  <strong style={{ color: 'var(--green)' }}>{fmtNum(pointsOf(r))}</strong>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
