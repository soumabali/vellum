import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../App";
import { Icon, Logo, ThemeControl } from "../ui";

type Info = { client: { name: string; id: string; kind: string; host: string }; scopes: { id: string; label: string }[]; resource: string; user: { email: string; name: string; role: string } };

/** OAuth consent for MCP clients (ChatGPT, Claude, Cursor…). Reached at /oauth/authorize after signing in. */
export function ConsentPage() {
  const { state, refresh } = useAuth();
  const params = Object.fromEntries(new URLSearchParams(location.search));
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState("");
  const [write, setWrite] = useState(true);
  const [busy, setBusy] = useState<"" | "allow" | "deny">("");
  useEffect(() => {
    api<Info & { redirect?: string }>(`/oauth/authorize?${new URLSearchParams(params)}`)
      .then((r) => { if (r.redirect) location.replace(r.redirect); else setInfo(r); })
      .catch((e) => setError((e as Error).message));
  }, []);
  const decide = async (approve: boolean) => {
    setBusy(approve ? "allow" : "deny"); setError("");
    try {
      const scopes = info!.scopes.map((s) => s.id).filter((s) => s !== "design_systems:write" || write);
      const r = await api<{ redirect: string }>("/oauth/authorize", { body: { params, approve, scopes } });
      location.replace(r.redirect);
    } catch (e) { setError((e as Error).message); setBusy(""); }
  };
  const signOut = async () => { await api("/auth/logout", { method: "POST" }); await refresh(); };
  const hasWrite = info?.scopes.some((s) => s.id === "design_systems:write");
  return (
    <div className="consent">
      <header className="consent-top"><Logo height={22} /><ThemeControl /></header>
      <main className="consent-card card" aria-labelledby="consent-h" aria-busy={!info && !error}>
        {!info && !error && <p className="muted" role="status">Checking the request…</p>}
        {error && !info && <>
          <div className="consent-icon danger" aria-hidden="true"><Icon name="circle-alert" size={24} /></div>
          <h1 id="consent-h">Can't connect this app</h1>
          <div className="error" role="alert">{error}</div>
          <p className="muted small">Go back to the app and start connecting again. If it keeps failing, remove and re-add the connector.</p>
        </>}
        {info && <>
          <div className="consent-icon" aria-hidden="true"><Icon name="plug" size={24} /></div>
          <h1 id="consent-h"><span className="client">{info.client.name}</span> wants to use your Vellum design systems</h1>
          <p className="muted small">Signed in as <b>{info.user.email}</b> · <button className="link" onClick={signOut}>Not you?</button></p>
          <fieldset className="consent-scopes">
            <legend>This app will be able to</legend>
            {info.scopes.map((s) => (
              <label key={s.id} className="check">
                <input type="checkbox" checked={s.id === "design_systems:write" ? write : true} disabled={s.id !== "design_systems:write"} onChange={(e) => setWrite(e.target.checked)} />
                <span><b>{s.id === "design_systems:write" ? "Create and edit (as drafts)" : "Read"}</b><span className="muted small">{s.label}</span></span>
              </label>
            ))}
          </fieldset>
          <ul className="consent-facts small">
            <li><Icon name="shield" size={16} />Only your own design systems. No presentations, account settings or admin tools.</li>
            {hasWrite && <li><Icon name="history" size={16} />Edits are saved as draft versions. Your decks keep the active version until you activate a draft in Vellum.</li>}
            <li><Icon name="eye" size={16} />Vellum admins can see all design systems, including ones made through this connection, and may copy good ones as Vellum templates.</li>
            <li><Icon name="x" size={16} />You can disconnect at any time in <Link to="/settings/mcp">Settings › Connected apps</Link>.</li>
          </ul>
          <p className="muted small">After you allow, you return to <b>{info.client.host}</b>.</p>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="row end">
            <button className="ghost" onClick={() => decide(false)} disabled={!!busy}>{busy === "deny" ? "Cancelling…" : "Cancel"}</button>
            <button className="primary" onClick={() => decide(true)} disabled={!!busy}>{busy === "allow" ? "Connecting…" : "Allow"}</button>
          </div>
        </>}
      </main>
      {state.impersonation && <p className="muted small">You are viewing as another user; connecting apps is disabled.</p>}
    </div>
  );
}
