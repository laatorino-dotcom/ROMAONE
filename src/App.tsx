import React, { useCallback, useEffect, useState } from 'react';
import { api } from './lib/api';
import { emit } from './lib/bus';
import { useAuth, useRoute, useTheme } from './lib/store';
import { useWs } from './lib/ws';
import { Avatar, Icon, Logo, RomiWheel, Spinner } from './components/ui';
import Welcome from './pages/Welcome';
import Feed from './pages/Feed';
import Friends from './pages/Friends';
import Videos from './pages/Videos';
import Live, { LiveRoom, BattleRoom } from './pages/Live';
import Messenger from './pages/Messenger';
import Notifications from './pages/Notifications';
import Search from './pages/Search';
import Profile from './pages/Profile';
import Settings from './pages/Settings';
import Wallet from './pages/Wallet';
import Rankings from './pages/Rankings';
import Groups from './pages/Groups';
import Admin from './pages/Admin';
import { CallLayer } from './lib/calls';

type NavItem = { to: string; label: string; icon: string; badge?: 'notif' | 'msg' };

export default function App() {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3">
        <RomiWheel size={70} />
        <Spinner size={22} />
      </div>
    );
  }
  if (!user) return <Welcome onAuthed={() => {}} />;
  return <Shell />;
}

function Shell() {
  const { user, logout } = useAuth();
  const { path, navigate } = useRoute();
  const { theme, toggle } = useTheme();
  const [notifUnread, setNotifUnread] = useState(0);
  const [msgUnread, setMsgUnread] = useState(0);

  const loadCounts = useCallback(async () => {
    try {
      const n = await api('/notifications');
      const list: any[] = n?.notifications || (Array.isArray(n) ? n : []);
      const unread = typeof n?.unread === 'number' ? n.unread : list.filter((x) => x && !x.is_read).length;
      setNotifUnread(unread);
    } catch {
      /* keep previous count */
    }
    try {
      const c = await api('/conversations');
      const list: any[] = c?.conversations || (Array.isArray(c) ? c : []);
      setMsgUnread(list.reduce((s: number, x: any) => s + (x?.unread || 0), 0));
    } catch {
      /* keep previous count */
    }
  }, []);

  useEffect(() => {
    loadCounts();
    const t = setInterval(loadCounts, 60000);
    return () => clearInterval(t);
  }, [loadCounts, path]);

  useWs((ev) => {
    if (!ev || typeof ev.type !== 'string') return;
    const t: string = ev.type;
    if (t === 'notification' || t === 'notif') {
      setNotifUnread((n) => n + 1);
      loadCounts();
    }
    if (t.startsWith('msg:') || t.startsWith('message') || t.startsWith('conv:')) {
      loadCounts();
    }
    if (t === 'call:ended' || t === 'call:declined' || t === 'live:ended') loadCounts();
  });

  const nav: NavItem[] = [
    { to: '/', label: 'Home', icon: 'home' },
    { to: '/friends', label: 'Friends', icon: 'users' },
    { to: '/videos', label: 'Videos', icon: 'video' },
    { to: '/live', label: 'LIVE', icon: 'live' },
    { to: '/messages', label: 'Messages', icon: 'message', badge: 'msg' },
    { to: '/notifications', label: 'Notifications', icon: 'bell', badge: 'notif' },
    { to: '/search', label: 'Search', icon: 'search' },
    { to: '/profile', label: 'Profile', icon: 'user' },
    { to: '/wallet', label: 'Wallet', icon: 'wallet' },
    { to: '/rankings', label: 'Rankings', icon: 'trophy' },
    { to: '/groups', label: 'Groups', icon: 'group' },
    { to: '/settings', label: 'Settings', icon: 'settings' },
  ];
  if (user.role === 'admin') nav.push({ to: '/admin', label: 'Admin', icon: 'shield' });

  const isActive = (to: string) => (to === '/' ? path === '/' : path === to || path.startsWith(to + '/'));

  const openCompose = () => {
    navigate('/');
    setTimeout(() => emit('compose'), 60);
  };

  return (
    <div className="min-h-dvh">
      <div className="neon-bg" aria-hidden />

      {/* Desktop sidebar */}
      <aside className="glass fixed left-0 top-0 z-30 hidden h-dvh w-[248px] flex-col gap-1 overflow-y-auto border-r p-3 lg:flex no-scrollbar" style={{ borderColor: 'var(--line)' }}>
        <div className="mb-3 px-2 pt-1">
          <Logo size="sm" />
        </div>
        <button className="btn btn-primary mb-3 w-full" onClick={openCompose}>
          <Icon name="plus" size={18} /> Create Post
        </button>
        <nav className="flex flex-1 flex-col gap-1">
          {nav.map((it) => (
            <button key={it.to} className={`nav-item ${isActive(it.to) ? 'nav-active' : ''}`} onClick={() => navigate(it.to)}>
              <Icon name={it.icon} size={19} filled={isActive(it.to)} />
              <span className="flex-1 text-left">{it.label}</span>
              {it.badge === 'notif' && notifUnread > 0 && <span className="badge badge-red">{notifUnread > 99 ? '99+' : notifUnread}</span>}
              {it.badge === 'msg' && msgUnread > 0 && <span className="badge badge-blue">{msgUnread > 99 ? '99+' : msgUnread}</span>}
            </button>
          ))}
        </nav>
        <div className="divider" />
        <button className="list-row w-full text-left" onClick={() => navigate('/profile')}>
          <Avatar user={user} size={38} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold">{user.first_name} {user.last_name}</span>
            <span className="muted block truncate text-xs">@{user.username}</span>
          </span>
        </button>
        <button className="btn btn-sm btn-ghost w-full" onClick={toggle}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} /> {theme === 'dark' ? 'Light mode' : 'Dark mode'}
        </button>
        <button
          className="btn btn-sm btn-ghost w-full"
          onClick={async () => {
            await logout();
            navigate('/');
          }}
        >
          <Icon name="logout" size={16} /> Log Out
        </button>
      </aside>

      {/* Top bar */}
      <header className="glass sticky top-0 z-20 flex items-center gap-2 border-b px-3 py-2 lg:hidden" style={{ borderColor: 'var(--line)' }}>
        <button className="flex items-center" onClick={() => navigate('/')} aria-label="ROMAONE home">
          <Logo size="sm" />
        </button>
        <div className="flex-1" />
        <button className="icon-btn" onClick={() => navigate('/search')} title="Search">
          <Icon name="search" size={19} />
        </button>
        <button className="icon-btn relative" onClick={() => navigate('/notifications')} title="Notifications">
          <Icon name="bell" size={19} />
          {notifUnread > 0 && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full" style={{ background: 'var(--red)' }} />}
        </button>
        <button className="icon-btn" onClick={toggle} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={19} />
        </button>
        <button onClick={() => navigate('/profile')} title="Profile">
          <Avatar user={user} size={34} />
        </button>
      </header>

      {/* Main */}
      <main className="relative z-10 px-3 pb-28 pt-3 sm:px-4 lg:ml-[248px] lg:pb-8">
        <div className="mx-auto w-full max-w-3xl">
          <Route path={path} />
        </div>
      </main>

      {/* Mobile bottom nav */}
      <nav className="bottom-nav lg:hidden">
        {[
          { to: '/', label: 'Home', icon: 'home' },
          { to: '/videos', label: 'Videos', icon: 'video' },
          { to: '__create', label: 'Create', icon: 'plus' },
          { to: '/live', label: 'LIVE', icon: 'live' },
          { to: '/messages', label: 'Chats', icon: 'message', badge: msgUnread },
          { to: '/profile', label: 'Profile', icon: 'user' },
        ].map((it: any) => (
          <button
            key={it.to}
            className={`bn-item ${it.to === '__create' ? 'bn-create' : ''} ${isActive(it.to) ? 'bn-active' : ''}`}
            onClick={() => (it.to === '__create' ? openCompose() : navigate(it.to))}
          >
            <span className="relative">
              <Icon name={it.icon} size={21} filled={isActive(it.to) && it.to !== '__create'} />
              {!!it.badge && <span className="absolute -right-1.5 -top-1 h-2 w-2 rounded-full" style={{ background: 'var(--red)' }} />}
            </span>
            <span className="text-[10px] font-semibold">{it.label}</span>
          </button>
        ))}
      </nav>

      <CallLayer />
    </div>
  );
}

function NotFound() {
  const { navigate } = useRoute();
  return (
    <div className="glass flex flex-col items-center gap-3 p-8 text-center">
      <Icon name="compass" size={36} />
      <h2 className="h2">Page not found</h2>
      <p className="muted text-sm">This page does not exist in ROMAONE.</p>
      <button className="btn btn-primary" onClick={() => navigate('/')}>
        Go to Home
      </button>
    </div>
  );
}

function Route({ path }: { path: string }) {
  if (path === '/' || path === '') return <Feed />;
  if (path === '/friends') return <Friends />;
  if (path === '/videos') return <Videos />;
  if (path === '/live') return <Live />;
  let m = path.match(/^\/live\/(\d+)$/);
  if (m) return <LiveRoom id={Number(m[1])} />;
  m = path.match(/^\/battle\/(\d+)$/);
  if (m) return <BattleRoom id={Number(m[1])} />;
  if (path === '/messages' || path.startsWith('/messages/')) return <Messenger />;
  if (path === '/notifications') return <Notifications />;
  if (path === '/search') return <Search />;
  if (path === '/profile' || path.startsWith('/profile/')) return <Profile />;
  if (path.startsWith('/u/')) return <Profile />;
  if (path === '/settings') return <Settings />;
  if (path === '/wallet') return <Wallet />;
  if (path === '/rankings') return <Rankings />;
  if (path === '/groups' || path.startsWith('/groups/')) return <Groups />;
  if (path === '/admin') return <Admin />;
  if (path === '/calls') return <Messenger />;
  return <NotFound />;
}
