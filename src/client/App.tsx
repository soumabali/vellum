import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { Icon, Logo, Mark, ThemeControl } from "./ui";
import type { IconName } from "./ui/icons.gen";
import { currentPref, setThemePref, setThemeSync, usePref } from "./theme/theme";
import { api, type User } from "./api";
import { AuthPage } from "./pages/Auth";
import { PresentationsPage } from "./pages/Presentations";
import { DesignSystemsPage } from "./pages/DesignSystems";
import { DesignSystemEditor } from "./pages/DesignSystemEditor";
import { StudioPage } from "./pages/Studio";
import { SettingsPage } from "./pages/Settings";
import { AdminPage } from "./pages/Admin";
import { ImportPage } from "./pages/Import";
import { IngestPage } from "./pages/Ingest";
import { ConsentPage } from "./pages/Consent";

type AuthState = { user: User | null; needsSetup: boolean; registrationOpen: boolean; impersonation: { admin: User; expiresAt: string } | null };
const AuthCtx = createContext<{ state: AuthState; refresh: () => Promise<void> }>(null!);
export const useAuth = () => useContext(AuthCtx);

export function App() {
  const [state, setState] = useState<AuthState | null>(null);
  const [error, setError] = useState("");
  const refresh = async () => {
    try { setState(await api<AuthState>("/auth/state")); setError(""); }
    catch (e) { setError((e as Error).message); }
  };
  useEffect(() => { refresh(); }, []);
  // Theme follows the account: loaded on sign-in, pushed on change. localStorage (applied pre-paint) stays the fallback.
  const uid = state?.user?.id, serverTheme = state?.user?.theme ?? null, viewingAs = !!state?.impersonation;
  useEffect(() => {
    if (!uid || viewingAs) { setThemeSync(null); return; }
    const push = (p: string) => { api("/settings/theme", { method: "PUT", body: { theme: p } }).catch(() => { /* offline: the device choice still applies */ }); };
    setThemeSync(push);
    if (serverTheme) setThemePref(serverTheme, { sync: false }); else push(currentPref());
    return () => setThemeSync(null);
  }, [uid, viewingAs]);
  if (error) return <div className="center-screen"><div className="card narrow stack" role="alert"><Mark size={32} /><h2>Vellum can't reach its server</h2><p className="muted">{error}</p><p className="muted small">Check your connection and try again. Developers: check DATABASE_URL in .dev.vars and that Postgres is running (npm run db:local).</p><div><button onClick={refresh}><Icon name="refresh-cw" size={16} />Retry</button></div></div></div>;
  if (!state) return <div className="center-screen muted" role="status"><Mark size={32} title="Loading Vellum" /></div>;
  return (
    <AuthCtx.Provider value={{ state, refresh }}>
      {!state.user ? <AuthPage /> : location.pathname === "/oauth/authorize" ? <ConsentPage /> : (
        <div className={`app-root${state.impersonation ? " impersonating" : ""}`}>
          {state.impersonation && <ImpersonationBanner />}
          <Routes>
            <Route path="/studio/:id" element={<StudioPage />} />
            <Route path="*" element={<Shell />} />
          </Routes>
        </div>
      )}
    </AuthCtx.Provider>
  );
}

/** Always visible while an admin views someone else's account. Everything is read-only. */
function ImpersonationBanner() {
  const { state, refresh } = useAuth();
  const nav = useNavigate();
  const imp = state.impersonation!;
  const [left, setLeft] = useState(() => new Date(imp.expiresAt).getTime() - Date.now());
  useEffect(() => {
    const t = setInterval(() => {
      const ms = new Date(imp.expiresAt).getTime() - Date.now();
      setLeft(ms);
      if (ms <= 0) { clearInterval(t); refresh(); }
    }, 1000);
    return () => clearInterval(t);
  }, [imp.expiresAt]);
  const stop = async () => { await api("/auth/stop-impersonating", { method: "POST" }); await refresh(); nav("/admin"); };
  const mm = Math.max(0, Math.floor(left / 60000)), ss = Math.max(0, Math.floor((left % 60000) / 1000));
  return (
    <div className="imp-banner" role="status">
      <Icon name="eye" />
      <span>Viewing as <b>{state.user!.name}</b> ({state.user!.email}) · read-only · ends in <span aria-hidden="true">{mm}:{String(ss).padStart(2, "0")}</span><span className="sr-only">{mm} minutes</span></span>
      <button className="small" onClick={stop}>Stop viewing</button>
    </div>
  );
}

/** Page-level search query shown in the topbar (filters lists already loaded; no server search). */
const SearchCtx = createContext<{ q: string; setQ: (q: string) => void }>({ q: "", setQ: () => {} });
export const useSearch = () => useContext(SearchCtx);

function Shell() {
  const { state } = useAuth();
  const [collapsed, setCollapsed] = usePref<"0" | "1">("sidebar-collapsed", "0", ["0", "1"]);
  const [q, setQ] = useState("");
  const loc = useLocation();
  useEffect(() => setQ(""), [loc.pathname]);
  const searchable = loc.pathname === "/" ? "Search presentations" : loc.pathname === "/design-systems" ? "Search design systems" : null;
  const isAdmin = state.user!.role === "admin" && !state.impersonation;
  const items: [string, string, IconName][] = [["/", "Presentations", "layers"], ["/design-systems", "Design systems", "palette"], ["/settings", "Settings", "settings"]];
  if (isAdmin) items.push(["/admin", "Admin", "shield"]);
  return (
    <SearchCtx.Provider value={{ q, setQ }}>
      <div className={`shell${collapsed === "1" ? " collapsed" : ""}`}>
        <header className="topbar">
          <Link to="/" className="brand-link" aria-label="Vellum home"><Logo height={22} /></Link>
          <div className="spacer" />
          {searchable && (
            <div className="search" role="search"><Icon name="search" size={16} />
              <input type="search" placeholder={searchable} aria-label={searchable} value={q} onChange={(e) => setQ(e.target.value)} /></div>
          )}
          <ThemeControl />
          <ProfileMenu />
        </header>
        <aside className="side" aria-label="Main">
          <nav>
            {items.map(([to, label, icon]) => (
              <NavLink key={to} to={to} end={to === "/"} title={collapsed === "1" ? label : undefined}><Icon name={icon} size={20} /><span className="label">{label}</span></NavLink>
            ))}
          </nav>
          <div className="side-foot">
            <button className="side-toggle" onClick={() => setCollapsed(collapsed === "1" ? "0" : "1")} aria-expanded={collapsed !== "1"} aria-label={collapsed === "1" ? "Expand sidebar" : "Collapse sidebar"}>
              <Icon name={collapsed === "1" ? "panel-left-open" : "panel-left-close"} size={20} /><span className="label">Collapse</span></button>
          </div>
        </aside>
        <main className="main" id="main">
          <Routes>
            <Route path="/" element={<PresentationsPage />} />
            <Route path="/design-systems" element={<DesignSystemsPage />} />
            <Route path="/design-systems/:id" element={<DesignSystemEditor />} />
            <Route path="/settings/*" element={<SettingsPage />} />
            <Route path="/import" element={<ImportPage />} />
            <Route path="/ingests/:id" element={<IngestPage />} />
            {isAdmin && <Route path="/admin" element={<AdminPage />} />}
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </main>
      </div>
    </SearchCtx.Provider>
  );
}

/** Account menu: Escape and outside click close it; focus returns to the trigger. */
export function ProfileMenu() {
  const { state, refresh } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("keydown", onKey); addEventListener("mousedown", onDown);
    box.current?.querySelector<HTMLElement>(".menu a, .menu button")?.focus();
    return () => { removeEventListener("keydown", onKey); removeEventListener("mousedown", onDown); };
  }, [open]);
  const logout = async () => { await api("/auth/logout", { method: "POST" }); await refresh(); nav("/"); };
  const u = state.user!;
  return (
    <div className="profile" ref={box}>
      <button ref={btn} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} aria-label={`Account: ${u.name}`}>
        <span className="avatar" aria-hidden="true">{(u.name || u.email).slice(0, 1).toUpperCase()}</span>
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="who"><b>{u.name}</b><span>{u.email}</span>{u.role === "admin" && <em className="pill accent">Admin</em>}</div>
          <Link role="menuitem" to="/settings" onClick={() => setOpen(false)}><Icon name="settings" size={16} />Settings</Link>
          <button role="menuitem" onClick={logout}><Icon name="log-out" size={16} />Sign out</button>
        </div>
      )}
    </div>
  );
}
