import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../App";
import { Swatches } from "./DesignSystems";
import { ActionMenu, Dialog, Empty, Icon, useConfirm } from "../ui";

type U = { id: string; email: string; name: string; role: "user" | "admin"; isActive: boolean; createdAt: string; lastLoginAt: string | null; decks: number; presentations: number; designSystems: number };
const when = (s: string | null) => (s ? new Date(s).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never");

export function AdminPage() {
  const [tab, setTab] = useState<"users" | "audit" | "insights" | "systems">("users");
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Admin</h1><p className="muted">Accounts, impersonation (read-only, 30 minutes), audit log (including MCP), ingest insights and every user's design systems.</p></div>
      </header>
      <div className="tabs" role="tablist">
        {([["users", "Users"], ["audit", "Audit log"], ["insights", "Insights"], ["systems", "Design systems"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>
      {tab === "users" && <Users />}
      {tab === "audit" && <Audit />}
      {tab === "insights" && <Insights />}
      {tab === "systems" && <Systems />}
    </div>
  );
}

function Users() {
  const { state, refresh } = useAuth();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<U[] | null>(null);
  const [total, setTotal] = useState(0);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [temp, setTemp] = useState<{ email: string; password: string } | null>(null);
  const [deleting, setDeleting] = useState<U | null>(null);
  const [confirmEmail, setConfirmEmail] = useState("");
  const { ask, node: confirmNode } = useConfirm();
  const load = async (query = q) => { const r = await api(`/admin/users?q=${encodeURIComponent(query)}`); setRows(r.users); setTotal(r.total); };
  useEffect(() => { const t = setTimeout(() => load(q), 200); return () => clearTimeout(t); }, [q]);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try { await fn(); setMsg({ ok: true, text: ok }); await load(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  const viewAs = async (u: U) => {
    try { await api(`/admin/users/${u.id}/impersonate`, { method: "POST" }); await refresh(); nav("/"); }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); }
  };
  return (
    <div className="card flush">
      <div className="toolbar">
        <input className="search" type="search" placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search users" />
        <span className="muted small" role="status">{rows ? `${rows.length} shown · ${total} total` : "Loading…"}</span>
      </div>
      {msg && <div className={msg.ok ? "success" : "error"} role={msg.ok ? "status" : "alert"} style={{ margin: "12px 16px 0" }}>{msg.text}</div>}
      <div className="table-wrap"><table className="admin-table">
        <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Decks</th><th>Last sign-in</th><th>Joined</th><th><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>
          {rows?.map((u) => {
            const self = u.id === state.user!.id;
            return (
              <tr key={u.id} className={u.isActive ? "" : "off"}>
                <td><b>{u.name}</b><span className="muted small">{u.email}{self ? " · you" : ""}</span></td>
                <td>
                  <select value={u.role} disabled={self} aria-label={`Role for ${u.email}`} onChange={(e) => run(() => api(`/admin/users/${u.id}`, { method: "PATCH", body: { role: e.target.value } }), `${u.email} is now ${e.target.value}`)}>
                    <option value="user">User</option><option value="admin">Admin</option>
                  </select>
                </td>
                <td><span className={`badge ${u.isActive ? "ok" : "bad"}`}><Icon name={u.isActive ? "circle-check" : "circle-alert"} size={12} />{u.isActive ? "Active" : "Disabled"}</span></td>
                <td>{u.decks}</td>
                <td className="small">{when(u.lastLoginAt)}</td>
                <td className="small">{when(u.createdAt)}</td>
                <td className="actions">
                  {!self && <button className="ghost small" onClick={() => run(() => api(`/admin/users/${u.id}`, { method: "PATCH", body: { isActive: !u.isActive } }), `${u.email} ${u.isActive ? "disabled" : "enabled"}`)}>{u.isActive ? "Disable" : "Enable"}</button>}
                  <button className="ghost small" onClick={async () => (await ask({ title: "Reset password?", body: `Reset the password for ${u.email}? They are signed out everywhere.`, confirmLabel: "Reset password", danger: true })) && run(async () => { const r = await api(`/admin/users/${u.id}/reset-password`, { method: "POST" }); setTemp({ email: u.email, password: r.temporaryPassword }); }, `Password reset for ${u.email}`)}>Reset password</button>
                  {u.role !== "admin" && u.isActive && <button className="small" onClick={() => viewAs(u)} title="Read-only, 30 minutes, recorded in the audit log"><Icon name="eye" size={16} />View as</button>}
                  {!self && u.role !== "admin" && <ActionMenu label={`More actions for ${u.email}`} items={[{ label: "Delete account", icon: "trash-2", danger: true, onClick: () => { setConfirmEmail(""); setDeleting(u); } }]} />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      {rows?.length === 0 && <div style={{ padding: 16 }}><Empty icon="search" title="No users match"><p>Try another name or email.</p></Empty></div>}
      {temp && (
        <Dialog title="Temporary password" onClose={() => setTemp(null)}>
          <p className="muted">Shown once. Send it to {temp.email} privately; they can sign in with it right away.</p>
          <code className="temp-pw">{temp.password}</code>
          <div className="row end"><button className="ghost" onClick={() => navigator.clipboard?.writeText(temp.password)}><Icon name="copy" size={16} />Copy</button><button className="primary" onClick={() => setTemp(null)}>Done</button></div>
        </Dialog>
      )}
      {deleting && (
        <Dialog title="Delete this account?" onClose={() => setDeleting(null)}>
          <p>This permanently deletes {deleting.name}’s account, including {deleting.presentations} presentation{deleting.presentations === 1 ? "" : "s"} and {deleting.designSystems} design system{deleting.designSystems === 1 ? "" : "s"}, plus chat history, uploads and connected-app access. Public links will stop working. Vellum templates copied from their systems are not affected. This cannot be undone.</p>
          <label>Type {deleting.email} to confirm
            <input value={confirmEmail} onChange={(e) => setConfirmEmail(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} aria-label={`Type ${deleting.email} to confirm`} />
          </label>
          <div className="row end">
            <button type="button" className="ghost" onClick={() => setDeleting(null)}>Cancel</button>
            <button type="button" className="danger solid" disabled={confirmEmail.trim().toLowerCase() !== deleting.email.toLowerCase()} onClick={() => {
              const u = deleting;
              setDeleting(null);
              run(() => api(`/admin/users/${u.id}`, { method: "DELETE", body: { email: confirmEmail.trim() } }), `Deleted ${u.email}`);
            }}>Delete account</button>
          </div>
        </Dialog>
      )}
      {confirmNode}
    </div>
  );
}

const ACTIONS: Record<string, string> = {
  "impersonate.start": "Started viewing as", "impersonate.stop": "Stopped viewing as", "user.disable": "Disabled", "user.enable": "Enabled",
  "user.role": "Changed role of", "user.reset_password": "Reset password of", "user.self_delete": "Deleted own account", "user.delete": "Deleted account of", "design_system.promote": "Promoted design system to global", "design_system.demote": "Made design system private",
  "design_system.make_global": "Copied as Vellum template", "mcp.grant": "MCP: connected app", "mcp.grant.revoke": "MCP: disconnected app", "mcp.pat.create": "MCP: created access token", "mcp.pat.revoke": "MCP: revoked access token", "mcp.denied": "MCP: denied (scope)",
};
const actionLabel = (a: string) => ACTIONS[a] ?? (a.startsWith("mcp.tool.") ? `MCP: ${a.slice(9)}` : a);
function Audit() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [filter, setFilter] = useState("");
  useEffect(() => { setRows(null); api(`/admin/audit${filter ? `?action=${encodeURIComponent(filter)}` : ""}`).then((r) => setRows(r.entries)); }, [filter]);
  return (
    <div className="card flush table-wrap">
      <div className="toolbar"><label className="row small">Show<select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter audit log">
        <option value="">Everything</option><option value="mcp.">MCP (connected apps)</option><option value="mcp.tool.">MCP tool calls</option><option value="impersonate.">Impersonation</option><option value="user.">User changes</option><option value="design_system.">Design systems</option>
      </select></label><span className="muted small" role="status">{rows ? `${rows.length} entries` : "Loading…"}</span></div>
      <table className="admin-table">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
        <tbody>
          {rows?.map((e) => (
            <tr key={e.id}><td className="small">{when(e.createdAt)}</td><td>{e.actorEmail || "—"}</td><td>{actionLabel(e.action)}</td><td>{e.targetEmail || e.meta?.name || "—"}</td>
              <td className="small muted">{e.meta && Object.keys(e.meta).length ? Object.entries(e.meta).map(([k, v]) => `${k}: ${String(v)}`).join(" · ") : ""}{e.ip ? ` · ${e.ip}` : ""}</td></tr>
          ))}
          {rows?.length === 0 && <tr><td colSpan={5} className="muted">No entries.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

function Insights() {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { api("/admin/insights").then((r) => setRows(r.insights)); }, []);
  return (
    <div className="insights">
      <p className="muted small">Written automatically for every HTML ingest by any user. Design patterns only: palettes, type, components and layouts. Never deck content.</p>
      {rows?.length === 0 && <Empty icon="file-up" title="No ingests yet"><p>Insight notes appear here after anyone imports an HTML deck.</p></Empty>}
      {rows?.map((n) => (
        <article key={n.id} className="card insight">
          <header className="row between"><div className="row"><span className={`score s${Math.floor(n.qualityScore / 20)}`}>{n.qualityScore}</span><b>{n.summary}</b></div><span className="muted small">{n.userEmail} · {when(n.createdAt)} · {n.source === "ai" ? "AI" : "heuristic"}</span></header>
          <div className="insight-cols">
            <div><h4>Strengths</h4><ul>{n.strengths.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul></div>
            <div><h4>Components</h4><div className="chips">{n.components.map((s: string, i: number) => <span key={i} className="chip">{s}</span>)}</div>
              <h4>Fonts</h4><div className="chips">{n.fonts.map((s: string, i: number) => <span key={i} className="chip">{s}</span>)}</div></div>
            <div><h4>Layout patterns</h4><ul>{n.layoutPatterns.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
              <div className="palette">{n.palette.map((c: string) => <i key={c} title={c} style={{ background: c }} />)}</div></div>
          </div>
        </article>
      ))}
    </div>
  );
}

const DS_FILTERS = [["all", "All"], ["mcp", "Connected apps"], ["ingest", "Imported"], ["templates", "Vellum templates"], ["global", "Global"]] as const;
function Systems() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [q, setQ] = useState("");
  const [f, setF] = useState<(typeof DS_FILTERS)[number][0]>("all");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<{ name: string; html: string } | null>(null);
  const { ask, node: confirmNode } = useConfirm();
  const load = (query = q) => api(`/admin/design-systems?q=${encodeURIComponent(query)}`).then((r) => setRows(r.designSystems));
  useEffect(() => { const t = setTimeout(() => load(q), 200); return () => clearTimeout(t); }, [q]);
  const shown = rows?.filter((d) => f === "all" || (f === "mcp" && d.origin === "mcp") || (f === "ingest" && d.source === "ingest") || (f === "templates" && d.vellumOwned) || (f === "global" && d.visibility === "global"));
  const run = async (fn: () => Promise<unknown>, ok: string) => { setMsg(null); try { await fn(); setMsg({ ok: true, text: ok }); await load(); } catch (e) { setMsg({ ok: false, text: (e as Error).message }); } };
  const makeGlobal = async (d: any) => {
    if (!(await ask({ title: `Make "${d.name}" global?`, body: `Vellum gets its own copy, visible to every user as a template. ${d.email}'s later edits or deletion won't affect it, and they'll see a "Used as template" badge.${d.templateUsedAt ? " This design system was already copied once; this makes another copy." : ""}`, confirmLabel: "Make global copy" }))) return;
    run(() => api(`/admin/design-systems/${d.id}/make-global`, { method: "POST" }), `"${d.name}" copied as a Vellum template`);
  };
  const toggle = (d: any) => run(() => api(`/admin/design-systems/${d.id}/visibility`, { body: { visibility: d.visibility === "global" ? "private" : "global" } }), d.visibility === "global" ? `"${d.name}" hidden from users` : `"${d.name}" is global again`);
  const show = async (d: any) => {
    const res = await fetch("/api/design-systems/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens: d.tokens }) });
    setPreview({ name: d.name, html: await res.text() });
  };
  return (
    <div className="stack">
      <div className="toolbar card">
        <input className="search" type="search" placeholder="Search by name or owner email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search design systems" />
        <div className="segmented" role="radiogroup" aria-label="Filter">{DS_FILTERS.map(([k, l]) => <label key={k} className={f === k ? "on" : ""}><input type="radio" name="ds-filter" checked={f === k} onChange={() => setF(k)} />{l}</label>)}</div>
        <span className="muted small" role="status">{shown ? `${shown.length} of ${rows!.length}` : "Loading…"}</span>
      </div>
      <p className="muted small">Every user's design systems, including ones made from connected apps (MCP). Users are told admins can see them. "Make global" creates a Vellum-owned copy; the owner's original stays theirs.</p>
      {msg && <div className={msg.ok ? "success" : "error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
      {shown?.length === 0 && <Empty icon="palette" title="No design systems match" />}
      <div className="grid cards">
        {shown?.map((d) => (
          <div key={d.id} className="ds-card">
            <Swatches tokens={d.tokens} />
            <div className="deck-meta col"><b>{d.name}</b><span className="muted small">{d.vellumOwned ? "Vellum template" : d.email} · v{d.activeVersion}{d.versionCount > 1 ? ` of ${d.versionCount}` : ""} · {when(d.updatedAt)}</span>
              <div className="pills">
                {d.origin === "mcp" && <em className="pill"><Icon name="plug" size={12} />Connected app</em>}
                {d.source === "ingest" && <em className="pill">Imported</em>}
                {d.draftVersion && <em className="pill">Draft v{d.draftVersion}</em>}
                {d.vellumOwned && <em className="pill accent">Vellum template</em>}
                {!d.vellumOwned && d.visibility === "global" && <em className="pill accent">Global (owner's)</em>}
                {d.templateUsedAt && <em className="pill accent"><Icon name="sparkles" size={12} />Used as template</em>}
              </div>
              <div className="row end">
                <button className="ghost small" onClick={() => show(d)} aria-label={`Preview ${d.name}`}><Icon name="eye" size={16} />Preview</button>
                {d.vellumOwned || d.visibility === "global"
                  ? <button className="small" onClick={() => toggle(d)}>{d.visibility === "global" ? "Make private" : "Make global"}</button>
                  : <button className="small" onClick={() => makeGlobal(d)} aria-label={`Make global copy of ${d.name}`}><Icon name="copy-plus" size={16} />Make global</button>}
              </div></div>
          </div>
        ))}
      </div>
      {preview && <Dialog title={`Preview: ${preview.name}`} wide onClose={() => setPreview(null)}><iframe title={`Preview of ${preview.name}`} className="preview-frame" srcDoc={preview.html} sandbox="allow-scripts" /></Dialog>}
      {confirmNode}
    </div>
  );
}
