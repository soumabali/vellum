import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { Swatches } from "./DesignSystems";

type Row = { id: string; title: string; slug: string; status: "draft" | "public" | "password" | "deleted"; updatedAt: string; slideCount: number; colors: any; sourceKind: string; purgeAt: string | null };
export const STATUS_LABEL: Record<string, string> = { draft: "Draft", public: "Public", password: "Password", deleted: "In trash" };
type DS = { id: string; name: string; description: string; tokens: any };

export function PresentationsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [systems, setSystems] = useState<DS[]>([]);
  const [open, setOpen] = useState(false);
  const [trash, setTrash] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    const [p, d] = await Promise.all([api(`/presentations${trash ? "?trash=1" : ""}`), api("/design-systems")]);
    setRows(p.presentations); setSystems(d.designSystems);
  };
  useEffect(() => { setRows(null); load(); }, [trash]);
  const act = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); await load(); } catch (e) { setError((e as Error).message); } };
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Presentations</h1><p className="muted">Every deck keeps its own snapshot of the design system it started from.</p></div>
        <div className="row"><Link className="btn ghost" to="/import">Create from HTML upload</Link><button className="primary" onClick={() => setOpen(true)}>New presentation</button></div>
      </header>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={!trash} className={!trash ? "on" : ""} onClick={() => setTrash(false)}>Presentations</button>
        <button role="tab" aria-selected={trash} className={trash ? "on" : ""} onClick={() => setTrash(true)}>Trash</button>
      </div>
      {error && <div className="error">{error}</div>}
      {trash && rows && (rows.length === 0 ? <div className="empty card"><h3>Trash is empty</h3><p className="muted">Deleted presentations stay here for 30 days.</p></div> : (
        <div className="card flush"><table className="admin-table">
          <thead><tr><th>Presentation</th><th>Deleted forever on</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}><td><b>{r.title}</b><span className="muted small">{r.slideCount} slides{r.sourceKind === "html" ? " · uploaded HTML" : ""}</span></td>
              <td className="small">{r.purgeAt ? new Date(r.purgeAt).toLocaleDateString(undefined, { dateStyle: "medium" }) : ""}</td>
              <td className="actions"><button className="small" onClick={() => act(() => api(`/presentations/${r.id}/restore`, { method: "POST" }))}>Restore</button>
                <button className="ghost small danger" onClick={() => confirm(`Delete "${r.title}" forever? This cannot be undone.`) && act(() => api(`/presentations/${r.id}?permanent=1`, { method: "DELETE" }))}>Delete forever</button></td></tr>
          ))}</tbody></table></div>
      ))}
      {!trash && rows && rows.length === 0 && (
        <div className="empty card"><h3>No presentations yet</h3><p className="muted">{systems.length ? "Start one and describe it in the chat." : "First create a design system, then start a presentation from it."}</p>
          {systems.length ? <button className="primary" onClick={() => setOpen(true)}>New presentation</button> : <Link className="btn primary" to="/design-systems">Create a design system</Link>}</div>
      )}
      <div className="grid cards">
        {!trash && rows?.map((r) => (
          <Link key={r.id} to={`/studio/${r.id}`} className="deck-card">
            <div className="deck-thumb" style={{ background: r.colors.background, color: r.colors.text }}>
              <span style={{ background: r.colors.accent }} className="dot" />
              <b>{r.title}</b>
            </div>
            <div className="deck-meta"><span>{r.sourceKind === "html" ? "Uploaded HTML" : `${r.slideCount} slides`}</span><span className={`status ${r.status}`}>{STATUS_LABEL[r.status]}</span></div>
          </Link>
        ))}
      </div>
      {open && <NewPresentation systems={systems} onClose={() => setOpen(false)} />}
    </div>
  );
}

function NewPresentation({ systems, onClose }: { systems: DS[]; onClose: () => void }) {
  const nav = useNavigate();
  const [title, setTitle] = useState("");
  const [dsId, setDsId] = useState(systems[0]?.id ?? "");
  const [error, setError] = useState("");
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try { const r = await api("/presentations", { body: { title, designSystemId: dsId } }); nav(`/studio/${r.presentation.id}`); }
    catch (err) { setError((err as Error).message); }
  };
  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={create}>
        <h2>New presentation</h2>
        <p className="muted small">1. Pick a design system. Its tokens are copied into this deck, so later changes to the system won't alter it.</p>
        {systems.length === 0 ? <div className="error">You need a design system first. <Link to="/design-systems">Create one</Link>.</div> : (
          <div className="ds-pick">
            {systems.map((s) => (
              <label key={s.id} className={`ds-option ${dsId === s.id ? "on" : ""}`}>
                <input type="radio" name="ds" checked={dsId === s.id} onChange={() => setDsId(s.id)} />
                <Swatches tokens={s.tokens} />
                <b>{s.name}{(s as any).visibility === "global" && <em className="pill">Global</em>}</b><span className="muted small">{s.tokens.typography.headingFont} / {s.tokens.typography.bodyFont}</span>
              </label>
            ))}
          </div>
        )}
        <p className="muted small">2. Give it a working title. You can change it later.</p>
        <input placeholder="e.g. Q3 Growth Review" value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus />
        {error && <div className="error">{error}</div>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={!dsId || !title}>Create and open studio</button></div>
      </form>
    </div>
  );
}
