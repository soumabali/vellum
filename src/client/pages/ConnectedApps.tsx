import { useEffect, useState } from "react";
import { api } from "../api";
import { useAuth } from "../App";
import { Dialog, Icon, useConfirm, useToast } from "../ui";

type Grant = { id: string; clientName: string; clientId: string | null; scopes: string[]; createdAt: string; lastUsedAt: string | null };
type Pat = { id: string; name: string; scopes: string[]; lastFour: string; createdAt: string; expiresAt: string; lastUsedAt: string | null };
type Data = { mcpUrl: string; grants: Grant[]; tokens: Pat[] };

const when = (s: string | null) => (s ? new Date(s).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "never");
const scopeText = (s: string[]) => (s.includes("design_systems:write") ? "Read + create/edit drafts" : "Read only");

/** Settings › Connected apps / MCP: the MCP URL, ChatGPT steps, OAuth grants and personal access tokens. */
export function ConnectedApps() {
  const { state } = useAuth();
  const readOnly = !!state.impersonation;
  const [d, setD] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const { flash: show, node: toastNode } = useToast();
  const load = () => api<Data>("/mcp/connections").then(setD).catch((e) => setErr((e as Error).message));
  useEffect(() => { load(); }, []);
  useEffect(() => { if (location.hash === "#mcp") document.getElementById("mcp")?.scrollIntoView(); }, [d]);
  const copy = async (text: string, what: string) => { try { await navigator.clipboard.writeText(text); show(`${what} copied`); } catch { show("Copy failed: select the text and copy it manually"); } };
  const revokeGrant = async (g: Grant) => {
    if (!(await ask({ title: `Disconnect ${g.clientName}?`, body: "Its access stops immediately. You can connect it again later.", confirmLabel: "Disconnect", danger: true }))) return;
    try { await api(`/mcp/grants/${g.id}`, { method: "DELETE" }); show(`${g.clientName} disconnected`); load(); } catch (e) { setErr((e as Error).message); }
  };
  const revokePat = async (t: Pat) => {
    if (!(await ask({ title: `Revoke "${t.name}"?`, body: "Apps using this token lose access immediately.", confirmLabel: "Revoke token", danger: true }))) return;
    try { await api(`/mcp/tokens/${t.id}`, { method: "DELETE" }); show("Token revoked"); load(); } catch (e) { setErr((e as Error).message); }
  };
  return (
    <section className="card form mcp" id="mcp" aria-labelledby="mcp-h">
      <div><h3 id="mcp-h">Connected apps / MCP</h3>
        <p className="muted small">Let ChatGPT, Claude, Cursor or another MCP client build and refine your design systems with Vellum's design guidelines. Apps only reach your own design systems; their edits are saved as drafts you activate here in Vellum.</p></div>
      <p className="notice" role="note">Vellum admins can see all design systems, including ones made through connected apps, and may copy good ones as Vellum templates (you'll see a "Used as template" badge).</p>
      {err && <div className="error" role="alert">{err}</div>}
      {d && <>
        <div className="mcp-url"><label htmlFor="mcp-url">MCP server URL</label>
          <div className="row"><input id="mcp-url" readOnly value={d.mcpUrl} onFocus={(e) => e.target.select()} /><button type="button" onClick={() => copy(d.mcpUrl, "URL")}><Icon name="copy" size={16} />Copy</button></div></div>
        <details className="mcp-steps">
          <summary>Connect to ChatGPT</summary>
          <ol>
            <li>In ChatGPT on the web, open <b>Settings › Apps / Plugins</b> and choose <b>+ (Add) › Add custom MCP server</b>. Custom MCP servers need a plan that allows them (Business, Enterprise or Edu workspaces with full write access; Pro can connect read/fetch). On a Business workspace an admin or owner may need to create it.</li>
            <li>Name it <b>Vellum</b>, paste the server URL above, and pick <b>OAuth</b> as authentication. Leave client ID/secret empty (ChatGPT registers itself).</li>
            <li>Confirm the custom-server warning and create it. ChatGPT opens Vellum: sign in, review the access and click <b>Allow</b>.</li>
            <li>In a chat, enable Vellum and ask e.g. <i>"Create a Vellum design system for my brand: deep green, warm cream, a serif headline font."</i> ChatGPT asks before each change.</li>
          </ol>
          <p className="muted small">Claude, Cursor and other clients: add a remote MCP server with this URL (OAuth), or use a personal access token below as a Bearer token.</p>
        </details>
        <div className="mcp-list"><h4>Connected apps</h4>
          {d.grants.length === 0 ? <p className="muted small">No apps connected yet.</p> : (
            <ul>{d.grants.map((g) => (
              <li key={g.id}><Icon name="plug" size={18} /><div><b>{g.clientName}</b><span className="muted small">{scopeText(g.scopes)} · connected {when(g.createdAt)} · last used {when(g.lastUsedAt)}</span></div>
                <button type="button" className="ghost danger small" disabled={readOnly} onClick={() => revokeGrant(g)}>Disconnect</button></li>))}</ul>)}
        </div>
        <div className="mcp-list"><div className="row between"><h4>Personal access tokens</h4><button type="button" className="small" disabled={readOnly} onClick={() => setCreating(true)}><Icon name="key-round" size={16} />New token</button></div>
          {d.tokens.length === 0 ? <p className="muted small">For clients without OAuth. Tokens are shown once and stored only as a hash.</p> : (
            <ul>{d.tokens.map((t) => (
              <li key={t.id}><Icon name="key-round" size={18} /><div><b>{t.name}</b><span className="muted small">vlm_pat_…{t.lastFour} · {scopeText(t.scopes)} · expires {when(t.expiresAt)} · last used {when(t.lastUsedAt)}</span></div>
                <button type="button" className="ghost danger small" disabled={readOnly} onClick={() => revokePat(t)}>Revoke</button></li>))}</ul>)}
        </div>
      </>}
      {creating && <NewTokenDialog onClose={() => setCreating(false)} onCreated={(tok) => { setCreating(false); setCreated(tok); load(); }} />}
      {created && (
        <Dialog title="Copy your new token" onClose={() => setCreated(null)}>
          <p className="muted small">This is the only time it is shown. Store it in your MCP client's settings as <code>Authorization: Bearer &lt;token&gt;</code>.</p>
          <div className="row"><input readOnly value={created} aria-label="New token" onFocus={(e) => e.target.select()} data-autofocus /><button type="button" onClick={() => copy(created, "Token")}><Icon name="copy" size={16} />Copy</button></div>
          <div className="row end"><button type="button" className="primary" onClick={() => setCreated(null)}>Done</button></div>
        </Dialog>)}
      {confirmNode}{toastNode}
    </section>
  );
}

function NewTokenDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (token: string) => void }) {
  const [name, setName] = useState("");
  const [write, setWrite] = useState(true);
  const [days, setDays] = useState(30);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr("");
    try {
      const r = await api<{ token: string }>("/mcp/tokens", { body: { name, days, scopes: write ? ["design_systems:read", "design_systems:write"] : ["design_systems:read"] } });
      onCreated(r.token);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Dialog title="New personal access token" onClose={onClose} onSubmit={submit}>
      <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="Cursor on my laptop" data-autofocus /></label>
      <label className="check"><input type="checkbox" checked={write} onChange={(e) => setWrite(e.target.checked)} />Allow creating and editing design systems (as drafts)</label>
      <label>Expires after<select value={days} onChange={(e) => setDays(Number(e.target.value))}>{[7, 30, 90, 365].map((n) => <option key={n} value={n}>{n} days</option>)}</select></label>
      {err && <div className="error" role="alert">{err}</div>}
      <div className="row end"><button type="button" className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !name.trim()}>{busy ? "Creating…" : "Create token"}</button></div>
    </Dialog>
  );
}
