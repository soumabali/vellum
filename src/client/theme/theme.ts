import { useEffect, useSyncExternalStore } from "react";

/** Dark / Light / System, stored per device in localStorage (no backend). index.html applies it before first paint. */
export type ThemePref = "dark" | "light" | "system";
export type Theme = "dark" | "light";
export const THEME_KEY = "vellum-theme";

export function readPref(storage: Pick<Storage, "getItem"> | null = safeStorage()): ThemePref {
  try { const v = storage?.getItem(THEME_KEY); return v === "dark" || v === "light" ? v : "system"; } catch { return "system"; }
}
export function resolveTheme(pref: ThemePref, systemDark: boolean): Theme {
  return pref === "system" ? (systemDark ? "dark" : "light") : pref;
}
function safeStorage(): Storage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }
const media = () => (typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null);

const listeners = new Set<() => void>();
let current: ThemePref = typeof window === "undefined" ? "system" : readPref();
function apply() {
  const t = resolveTheme(current, media()?.matches ?? true);
  const el = document.documentElement;
  el.dataset.theme = t; el.dataset.themePref = current;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "dark" ? "#141416" : "#F5F5F6");
  listeners.forEach((l) => l());
}
/** Set by App while a real (non-impersonated) user is signed in: pushes changes to the user's account. localStorage stays the pre-paint fallback. */
let syncFn: ((p: ThemePref) => void) | null = null;
export const setThemeSync = (fn: ((p: ThemePref) => void) | null) => { syncFn = fn; };
export const currentPref = () => current;
export function setThemePref(pref: ThemePref, opts: { sync?: boolean } = {}) {
  current = pref;
  if (opts.sync !== false) syncFn?.(pref);
  try { localStorage.setItem(THEME_KEY, pref); } catch { /* storage blocked: keep in memory only */ }
  apply();
}
/** OS changes only matter while the preference is System. */
let wired = false;
function wire() {
  if (wired || typeof window === "undefined") return; wired = true;
  media()?.addEventListener("change", () => { if (current === "system") apply(); });
  addEventListener("storage", (e) => { if (e.key === THEME_KEY) { current = readPref(); apply(); } });
}
export function useTheme(): { pref: ThemePref; theme: Theme; setPref: (p: ThemePref) => void } {
  useEffect(wire, []);
  const pref = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => current, () => "system" as ThemePref);
  const theme = (typeof document !== "undefined" ? (document.documentElement.dataset.theme as Theme) : "dark") ?? "dark";
  return { pref, theme, setPref: setThemePref };
}

/** Local reading preferences (chat text size, sidebar, studio layout). Device-local by design; no server storage. */
export function usePref<T extends string | number>(key: string, fallback: T, allowed?: readonly T[]): [T, (v: T) => void] {
  const k = `vellum-pref:${key}`;
  const get = (): T => {
    try { const raw = localStorage.getItem(k); if (raw == null) return fallback; const v = (typeof fallback === "number" ? Number(raw) : raw) as T; return !allowed || allowed.includes(v) ? v : fallback; } catch { return fallback; }
  };
  const value = useSyncExternalStore((cb) => { prefListeners.add(cb); return () => prefListeners.delete(cb); }, get, () => fallback);
  return [value, (v: T) => { try { localStorage.setItem(k, String(v)); } catch { /* ignore */ } prefListeners.forEach((l) => l()); }];
}
const prefListeners = new Set<() => void>();
