import { useToast } from './store';

/** Small adapter so pages can call notify('Saved') / notify('Boom', 'err') regardless of toast context shape. */
export function useNotify() {
  const t: any = useToast();
  return (msg: string, kind: 'ok' | 'err' | 'info' = 'ok') => {
    if (typeof t === 'function') return t(msg, kind);
    if (t && typeof t.push === 'function') return t.push(msg, kind);
    if (t && typeof t.toast === 'function') return t.toast(msg, kind);
    return undefined;
  };
}
