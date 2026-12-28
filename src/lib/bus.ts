type Handler = (detail: any) => void;

/** Tiny window event bus used for cross-page UI intents (compose, calls, live overlays). */
export function emit(name: string, detail?: any) {
  window.dispatchEvent(new CustomEvent('roma:' + name, { detail }));
}

export function on(name: string, handler: Handler): () => void {
  const h = (e: Event) => handler((e as CustomEvent).detail);
  window.addEventListener('roma:' + name, h);
  return () => window.removeEventListener('roma:' + name, h);
}
