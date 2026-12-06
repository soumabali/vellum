import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAuth, useSearch } from "../App";
import { Swatches } from "./DesignSystems";
import { ActionMenu, CharCount, Dialog, Empty, Icon, StatusPill, STATUS_META, useConfirm } from "../ui";
import { messageLengthError } from "../../shared/chatLimits";
import { queueFirstPrompt } from "./studioDraft";

type Row = { id: string; title: string; slug: string; status: "draft" | "public" | "password" | "deleted"; updatedAt: string; slideCount: number; colors: any; sourceKind: string; purgeAt: string | null };
export const STATUS_LABEL: Record<string, string> = Object.fromEntries(Object.entries(STATUS_META).map(([k, v]) => [k, v.label]));
type DS = { id: string; name: string; description: string; tokens: any; visibility?: string };

const IDEAS = [
  "A 10-slide investor pitch for a boutique coffee roastery in Bali raising $500K",
  "An 8-slide quarterly update for leadership with three KPIs and next steps",
  "A workshop deck that teaches a team how to run better weekly reviews",
];
const ago = (s: string) => {
  const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
  if (m < 1) return "just now"; if (m < 60) return `${m} min ago`; const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  return new Date(s).toLocaleDateString(undefined, { dateStyle: "medium" });
};

export function PresentationsPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [systems, setSystems] = useState<DS[]>([]);
  const [open, setOpen] = useState(false);
  const [trash, setTrash] = useState(false);
  const [error, setError] = useState("");
  const { q } = useSearch();
  const { state } = useAuth();
  const { ask, node: confirmNode } = useConfirm();
  const nav = useNavigate();
  const load = async () => {
    try {
      const [p, d] = await Promise.all([api(`/presentations${trash ? "?trash=1" : ""}`), api("/design-systems")]);
      setRows(p.presentations); setSystems(d.designSystems); setError("");
    } catch (e) { setError((e as Error).message); setRows([]); }
  };
  useEffect(() => { setRows(null); load(); }, [trash]);
  const act = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); await load(); } catch (e) { setError((e as Error).message); } };
  const duplicate = (r: Row) => act(async () => { const d = await api(`/presentations/${r.id}/duplicate`, { method: "POST" }); nav(`/studio/${d.presentation.id}`); });
  const viewingAs = !!state.impersonation;
  const moveToTrash = (r: Row) => act(async () => {
    if (!(await ask({ title: "Move to Trash?", body: <>“{r.title}” moves to the Trash. Shared links stop working until you restore it and share it again. It is deleted for good after 30 days.</>, confirmLabel: "Move to Trash", danger: true }))) return;
    await api(`/presentations/${r.id}`, { method: "DELETE" });
  });
  const needle = q.trim().toLowerCase();
  const shown = rows?.filter((r) => !needle || r.title.toLowerCase().includes(needle)) ?? null;
  const first = state.user!.name.split(" ")[0];
  return (
    <div className="page">
      {!trash && <CreateFromPrompt systems={systems} name={first} readOnly={!!state.impersonation} onAdvanced={() => setOpen(true)} />}
      <div className="section-head">
        <div className="tabs" role="tablist" aria-label="Presentations">
          <button role="tab" aria-selected={!trash} className={!trash ? "on" : ""} onClick={() => setTrash(false)}>Recent presentations</button>
          <button role="tab" aria-selected={trash} className={trash ? "on" : ""} onClick={() => setTrash(true)}><Icon name="trash-2" size={16} />Trash</button>
        </div>
        <div className="row"><Link className="btn small" to="/import"><Icon name="file-up" size={16} />Create from HTML upload</Link>
          <button className="small" onClick={() => setOpen(true)}><Icon name="plus" size={16} />New presentation</button></div>
      </div>
      {error && <div className="error" role="alert">{error} <button className="small" onClick={load}>Retry</button></div>}
      {!rows && <p className="muted" role="status">Loading presentations…</p>}
      {trash && shown && (rows!.length === 0 ? <Empty icon="trash-2" title="Trash is empty"><p>Deleted presentations stay here for 30 days, then they're removed for good.</p></Empty>
        : shown.length === 0 ? <Empty icon="search" title="No matches"><p>No presentation in the trash matches “{q}”.</p></Empty> : (
        <div className="card flush table-wrap"><table className="admin-table">
          <thead><tr><th>Presentation</th><th>Deleted forever on</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{shown.map((r) => (
            <tr key={r.id}><td><b>{r.title}</b><span className="muted small">{r.slideCount} slides{r.sourceKind === "html" ? " · uploaded HTML" : ""}</span></td>
              <td className="small">{r.purgeAt ? new Date(r.purgeAt).toLocaleDateString(undefined, { dateStyle: "medium" }) : ""}</td>
              <td className="actions">{!viewingAs && <><button className="small" onClick={() => act(() => api(`/presentations/${r.id}/restore`, { method: "POST" }))}><Icon name="rotate-ccw" size={16} />Restore</button>
                <button className="ghost small danger" onClick={async () => { if (await ask({ title: "Delete forever?", body: <>“{r.title}” will be deleted permanently. This cannot be undone.</>, confirmLabel: "Delete forever", danger: true })) act(() => api(`/presentations/${r.id}?permanent=1`, { method: "DELETE" })); }}>Delete forever</button></>}</td></tr>
          ))}</tbody></table></div>
      ))}
      {!trash && rows && rows.length === 0 && !error && (
        <Empty icon="layers" title="No presentations yet"><p>{systems.length ? "Describe your first deck above, or start from a blank presentation." : "First create a design system, then start a presentation from it."}</p>
          {!systems.length && <Link className="btn primary" to="/design-systems">Create a design system</Link>}</Empty>
      )}
      {!trash && rows && rows.length > 0 && shown!.length === 0 && <Empty icon="search" title="No matches"><p>No presentation title matches “{q}”.</p></Empty>}
      {!trash && <div className="grid cards">
        {shown?.map((r) => (
          <div key={r.id} className="deck-wrap">
            <Link to={`/studio/${r.id}`} className="deck-card">
              <div className="deck-thumb" style={{ background: r.colors.background, color: r.colors.text }} aria-hidden="true">
                <span style={{ background: r.colors.accent }} className="dot" />
                <b>{r.title}</b>
              </div>
              <div className="deck-meta"><span className="t"><b>{r.title}</b><span>{r.sourceKind === "html" ? "Uploaded HTML" : `${r.slideCount} slides`} · {ago(r.updatedAt)}</span></span><StatusPill status={r.status} /></div>
            </Link>
            <ActionMenu className="deck-menu" label={`Actions for ${r.title}`} items={[
              { label: "Duplicate", icon: "copy-plus", disabled: viewingAs, onClick: () => duplicate(r) },
              { label: "Export HTML (works offline)", icon: "download", disabled: viewingAs, href: `/api/presentations/${r.id}/export/html`, download: true },
              ...(r.sourceKind === "html" ? [] : [{ label: "Export PDF (opens print view)", icon: "printer" as const, disabled: viewingAs, href: `/api/presentations/${r.id}/export/pdf` }]),
              ...(!viewingAs ? [{ label: "Delete", icon: "trash-2" as const, danger: true, onClick: () => moveToTrash(r) }] : []),
            ]} />
          </div>
        ))}
      </div>}
      {open && <NewPresentation systems={systems} onClose={() => setOpen(false)} />}
      {confirmNode}
    </div>
  );
}

/** Prompt-first creation. Uses the existing create API, then the studio sends the prompt once through the existing chat API. */
function CreateFromPrompt({ systems, name, readOnly, onAdvanced }: { systems: DS[]; name: string; readOnly: boolean; onAdvanced: () => void }) {
  const nav = useNavigate();
  const [text, setText] = useState("");
  const [dsId, setDsId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ta = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!dsId && systems[0]) setDsId(systems[0].id); }, [systems]);
  const start = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const prompt = text.trim();
    if (!prompt || !dsId || busy) return;
    const tooLong = messageLengthError(prompt);
    if (tooLong) { setError(tooLong); return; }
    setBusy(true); setError("");
    const title = prompt.split("\n")[0].replace(/^(create|make|build|write)\s+(me\s+)?(a|an)\s+/i, "").slice(0, 80).trim() || "Untitled presentation";
    try {
      const r = await api("/presentations", { body: { title: title[0].toUpperCase() + title.slice(1), designSystemId: dsId } });
      queueFirstPrompt(r.presentation.id, prompt);
      nav(`/studio/${r.presentation.id}`);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  };
  return (
    <section className="hello" aria-labelledby="hello-h">
      <h1 id="hello-h">What will you create today{name ? `, ${name}` : ""}?</h1>
      <p className="muted">Describe the audience, the goal and the facts to include. Vellum drafts the slides with your design system.</p>
      <form className="create" onSubmit={start} aria-busy={busy}>
        <textarea ref={ta} value={text} onChange={(e) => setText(e.target.value)} rows={3} aria-label="Describe your presentation" disabled={readOnly}
          placeholder="Create a presentation about…" onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); start(); } }} />
        <div className="row">
          {systems.length > 0 ? (
            <label>Design system<select value={dsId} onChange={(e) => setDsId(e.target.value)}>{systems.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          ) : <span className="muted small">You need a design system first. <Link to="/design-systems">Create one</Link>.</span>}
          <div className="spacer" />
          <button type="button" className="ghost small" onClick={onAdvanced}>Blank presentation</button>
          <CharCount length={text.length} />
          <button className="primary" disabled={!text.trim() || !dsId || busy || readOnly || !!messageLengthError(text)}>{busy ? "Creating…" : "Start creating"}<Icon name="arrow-up" size={16} /></button>
        </div>
      </form>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="ideas" aria-label="Prompt ideas">
        {IDEAS.map((s) => <button key={s} type="button" onClick={() => { setText(s); ta.current?.focus(); }}>{s}</button>)}
      </div>
    </section>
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
    <Dialog title="New presentation" onClose={onClose} onSubmit={create} wide>
      <p className="muted">Pick a design system. Its tokens are copied into this deck, so later changes to the system won't alter it.</p>
      {systems.length === 0 ? <div className="error">You need a design system first. <Link to="/design-systems">Create one</Link>.</div> : (
        <div className="ds-pick" role="radiogroup" aria-label="Design system">
          {systems.map((s) => (
            <label key={s.id} className={`ds-option ${dsId === s.id ? "on" : ""}`}>
              <input type="radio" name="ds" checked={dsId === s.id} onChange={() => setDsId(s.id)} />
              <Swatches tokens={s.tokens} />
              <b>{s.name}{s.visibility === "global" && <> <em className="pill">Global</em></>}</b><span className="muted small">{s.tokens.typography.headingFont} / {s.tokens.typography.bodyFont}</span>
            </label>
          ))}
        </div>
      )}
      <label>Working title<input placeholder="e.g. Q3 Growth Review" value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus /><span className="muted small">You can change it later.</span></label>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row end"><button type="button" className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={!dsId || !title}>Create and open studio</button></div>
    </Dialog>
  );
}
