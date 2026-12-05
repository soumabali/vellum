import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../App";
import { Swatches } from "./DesignSystems";
import { Dialog, Empty, Icon, useConfirm } from "../ui";

type U = { id: string; email: string; name: string; role: "user" | "admin"; isActive: boolean; createdAt: string; lastLoginAt: string | null; decks: number };
const when = (s: string | null) => (s ? new Date(s).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never");

export function AdminPage() {
  const [tab, setTab] = useState<"users" | "audit" | "insights" | "systems">("users");
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Admin</h1><p className="muted">Accounts, impersonation (read-only, 30 minutes), audit log, ingest insights and global design systems.</p></div>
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
      {confirmNode}
    </div>
  );
}

const ACTIONS: Record<string, string> = {
  "impersonate.start": "Started viewing as", "impersonate.stop": "Stopped viewing as", "user.disable": "Disabled", "user.enable": "Enabled",
  "user.role": "Changed role of", "user.reset_password": "Reset password of", "user.self_delete": "Deleted own account", "design_system.promote": "Promoted design system to global", "design_system.demote": "Made design system private",
};
function Audit() {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => { api("/admin/audit").then((r) => setRows(r.entries)); }, []);
  return (
    <div className="card flush table-wrap">
      <table className="admin-table">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
        <tbody>
          {rows?.map((e) => (
            <tr key={e.id}><td className="small">{when(e.createdAt)}</td><td>{e.actorEmail || "—"}</td><td>{ACTIONS[e.action] ?? e.action}</td><td>{e.targetEmail || e.meta?.name || "—"}</td>
              <td className="small muted">{e.meta && Object.keys(e.meta).length ? Object.entries(e.meta).map(([k, v]) => `${k}: ${String(v)}`).join(" · ") : ""}{e.ip ? ` · ${e.ip}` : ""}</td></tr>
          ))}
          {rows?.length === 0 && <tr><td colSpan={5} className="muted">No admin actions yet.</td></tr>}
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

function Systems() {
  const [rows, setRows] = useState<any[] | null>(null);
  const load = () => api("/admin/design-systems").then((r) => setRows(r.designSystems));
  useEffect(() => { load(); }, []);
  const toggle = async (d: any) => { await api(`/admin/design-systems/${d.id}/visibility`, { body: { visibility: d.visibility === "global" ? "private" : "global" } }); load(); };
  return (
    <div className="grid cards">
      {rows?.length === 0 && <Empty icon="palette" title="No imported or global design systems yet" />}
      {rows?.map((d) => (
        <div key={d.id} className="ds-card">
          <Swatches tokens={d.tokens} />
          <div className="deck-meta col"><b>{d.name}</b><span className="muted small">{d.email} · {d.source === "ingest" ? "imported" : "manual"}</span>
            <div className="row between"><span className={`badge ${d.visibility === "global" ? "ok" : ""}`}><Icon name={d.visibility === "global" ? "layers" : "lock"} size={12} />{d.visibility === "global" ? "Global" : "Private"}</span>
              <button className="small" onClick={() => toggle(d)} aria-label={`${d.visibility === "global" ? "Make private" : "Promote to global"}: ${d.name}`}>{d.visibility === "global" ? "Make private" : "Promote to global"}</button></div></div>
        </div>
      ))}
    </div>
  );
}
