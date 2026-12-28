import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from './api';

type User = any;

type AuthState = {
  user: User | null;
  loading: boolean;
  setUser: (u: User | null) => void;
  refresh: () => Promise<User | null>;
  logout: () => Promise<void>;
  patchUser: (p: Partial<User>) => void;
};

const AuthCtx = createContext<AuthState>({
  user: null,
  loading: true,
  setUser: () => {},
  refresh: async () => null,
  logout: async () => {},
  patchUser: () => {},
});
export const useAuth = () => useContext(AuthCtx);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const res = await api('/auth/me');
      setUser(res?.user || null);
      return res?.user || null;
    } catch {
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST', body: {} });
    } catch {
      /* ignore */
    }
    setUser(null);
  }, []);

  const patchUser = useCallback((p: Partial<User>) => {
    setUser((u) => (u ? { ...u, ...p } : u));
  }, []);

  const value = useMemo(
    () => ({ user, loading, setUser, refresh, logout, patchUser }),
    [user, loading, refresh, logout, patchUser],
  );
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

/* ---------------- Toasts ---------------- */
type Toast = { id: number; msg: string; kind: 'ok' | 'err' | 'info' };
const ToastCtx = createContext<(msg: string, kind?: Toast['kind']) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((msg: string, kind: Toast['kind'] = 'ok') => {
    const id = Date.now() + Math.random();
    setItems((l) => [...l, { id, msg, kind }]);
    setTimeout(() => setItems((l) => l.filter((t) => t.id !== id)), 3800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="fixed left-1/2 top-4 z-[120] flex -translate-x-1/2 flex-col items-center gap-2 px-3 pointer-events-none" style={{ maxWidth: 420, width: 'calc(100% - 24px)' }}>
        {items.map((t) => (
          <div
            key={t.id}
            className="anim-pop glass-2 px-4 py-2.5 text-sm font-semibold shadow-lg pointer-events-auto"
            style={{
              borderColor: t.kind === 'err' ? 'rgba(255,51,88,.6)' : t.kind === 'ok' ? 'rgba(0,229,141,.55)' : 'var(--line)',
              color: t.kind === 'err' ? 'var(--red)' : t.kind === 'ok' ? 'var(--green)' : 'var(--text)',
            }}
          >
            {t.msg}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------------- Theme ---------------- */
type Theme = 'dark' | 'light';
type ThemeState = { theme: Theme; setTheme: (t: Theme) => void; toggle: () => void };
const ThemeCtx = createContext<ThemeState>({ theme: 'dark', setTheme: () => {}, toggle: () => {} });
export const useTheme = () => useContext(ThemeCtx);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    const saved = localStorage.getItem('roma_theme');
    return saved === 'light' ? 'light' : 'dark';
  });
  const apply = useCallback((t: Theme) => {
    const el = document.documentElement;
    el.classList.toggle('light', t === 'light');
    el.classList.toggle('dark', t === 'dark');
    el.style.fontSize = localStorage.getItem('roma_font') || '16px';
  }, []);
  useEffect(() => {
    apply(theme);
    localStorage.setItem('roma_theme', theme);
  }, [theme, apply]);
  const value = useMemo(
    () => ({ theme, setTheme: setThemeState, toggle: () => setThemeState((t) => (t === 'dark' ? 'light' : 'dark')) }),
    [theme],
  );
  return <ThemeCtx.Provider value={value}>{children}</ThemeCtx.Provider>;
}

/* ---------------- Router (history based) ---------------- */
type RouteState = { path: string; navigate: (to: string, replace?: boolean) => void; query: URLSearchParams };
const RouteCtx = createContext<RouteState>({ path: '/', navigate: () => {}, query: new URLSearchParams() });
export const useRoute = () => useContext(RouteCtx);

export function RouteProvider({ children }: { children: React.ReactNode }) {
  const [path, setPath] = useState(() => window.location.pathname + window.location.search);
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname + window.location.search);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const navigate = useCallback((to: string, replace = false) => {
    const url = to.startsWith('/') ? to : '/' + to;
    if (url === window.location.pathname + window.location.search) return;
    if (replace) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
    setPath(window.location.pathname + window.location.search);
    window.scrollTo({ top: 0 });
  }, []);
  const value = useMemo(() => {
    const [p, q = ''] = path.split('?');
    return { path: p, navigate, query: new URLSearchParams(q) };
  }, [path, navigate]);
  return <RouteCtx.Provider value={value}>{children}</RouteCtx.Provider>;
}
