import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { Swatches } from "./DesignSystems";

type Row = { id: string; title: string; slug: string; status: "draft" | "public"; updatedAt: string; slideCount: number; colors: any };
type DS = { id: string; name: string; description: string; tokens: any };

export function PresentationsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [systems, setSystems] = useState<DS[]>([]);
  const [open, setOpen] = useState(false);
  const load = async () => {
    const [p, d] = await Promise.all([api("/presentations"), api("/design-systems")]);
    setRows(p.presentations); setSystems(d.designSystems);
  };
  useEffect(() => { load(); }, []);
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Presentations</h1><p className="muted">Every deck keeps its own snapshot of the design system it started from.</p></div>
        <button className="primary" onClick={() => setOpen(true)}>New presentation</button>
      </header>
      {rows && rows.length === 0 && (
        <div className="empty card"><h3>No presentations yet</h3><p className="muted">{systems.length ? "Start one and describe it in the chat." : "First create a design system, then start a presentation from it."}</p>
          {systems.length ? <button className="primary" onClick={() => setOpen(true)}>New presentation</button> : <Link className="btn primary" to="/design-systems">Create a design system</Link>}</div>
      )}
      <div className="grid cards">
        {rows?.map((r) => (
          <Link key={r.id} to={`/studio/${r.id}`} className="deck-card">
            <div className="deck-thumb" style={{ background: r.colors.background, color: r.colors.text }}>
              <span style={{ background: r.colors.accent }} className="dot" />
              <b>{r.title}</b>
            </div>
            <div className="deck-meta"><span>{r.slideCount} slides</span><span className={`status ${r.status}`}>{r.status === "public" ? "Public" : "Draft"}</span></div>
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
                <b>{s.name}</b><span className="muted small">{s.tokens.typography.headingFont} / {s.tokens.typography.bodyFont}</span>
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
