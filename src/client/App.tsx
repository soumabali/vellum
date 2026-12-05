import { createContext, useContext, useEffect, useState } from "react";
import { NavLink, Navigate, Route, Routes, useNavigate } from "react-router-dom";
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
  if (error) return <div className="center-screen"><div className="card narrow"><h2>Vellum can't reach its database</h2><p className="muted">{error}</p><p className="muted small">Check DATABASE_URL in .dev.vars and that Postgres is running (npm run db:local).</p></div></div>;
  if (!state) return <div className="center-screen muted">Loading…</div>;
  return (
    <AuthCtx.Provider value={{ state, refresh }}>
      {!state.user ? <AuthPage /> : (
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
      <span className="imp-eye" aria-hidden="true">👁</span>
      <span>Viewing as <b>{state.user!.name}</b> ({state.user!.email}) · read-only · ends in {mm}:{String(ss).padStart(2, "0")}</span>
      <button className="small" onClick={stop}>Stop viewing</button>
    </div>
  );
}

function Shell() {
  const { state, refresh } = useAuth();
  const nav = useNavigate();
  const logout = async () => { await api("/auth/logout", { method: "POST" }); await refresh(); nav("/"); };
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><span className="logo-mark">V</span> Vellum</div>
        <nav>
          <NavLink to="/" end>Presentations</NavLink>
          <NavLink to="/design-systems">Design systems</NavLink>
          <NavLink to="/settings">Settings</NavLink>
          {state.user!.role === "admin" && !state.impersonation && <NavLink to="/admin">Admin</NavLink>}
        </nav>
        <div className="side-foot">
          <div className="who"><b>{state.user!.name}</b><span>{state.user!.email}</span>{state.user!.role === "admin" && <em className="pill">Admin</em>}</div>
          <button className="ghost small" onClick={logout}>Sign out</button>
        </div>
      </aside>
      <main className="main">
        <Routes>
          <Route path="/" element={<PresentationsPage />} />
          <Route path="/design-systems" element={<DesignSystemsPage />} />
          <Route path="/design-systems/:id" element={<DesignSystemEditor />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/import" element={<ImportPage />} />
          <Route path="/ingests/:id" element={<IngestPage />} />
          {state.user!.role === "admin" && !state.impersonation && <Route path="/admin" element={<AdminPage />} />}
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  );
}
