import { createContext, useContext, useEffect, useState } from "react";
import { NavLink, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { api, type User } from "./api";
import { AuthPage } from "./pages/Auth";
import { PresentationsPage } from "./pages/Presentations";
import { DesignSystemsPage } from "./pages/DesignSystems";
import { DesignSystemEditor } from "./pages/DesignSystemEditor";
import { StudioPage } from "./pages/Studio";
import { SettingsPage } from "./pages/Settings";

type AuthState = { user: User | null; needsSetup: boolean; registrationOpen: boolean };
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
        <Routes>
          <Route path="/studio/:id" element={<StudioPage />} />
          <Route path="*" element={<Shell />} />
        </Routes>
      )}
    </AuthCtx.Provider>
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
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  );
}
