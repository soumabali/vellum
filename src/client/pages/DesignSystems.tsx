import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAuth, useSearch } from "../App";
import { ActionMenu, Empty, Icon, useConfirm } from "../ui";

export function Swatches({ tokens }: { tokens: any }) {
  const c = tokens.colors;
  return (
    <div className="swatches" style={{ background: c.background }}>
      <span className="sw-type" style={{ color: c.text, fontFamily: `"${tokens.typography.headingFont}", serif` }}>Aa</span>
      <div className="sw-row">{[c.accent, ...c.chart.slice(1, 4), c.surface].map((x: string, i: number) => <i key={i} style={{ background: x }} />)}</div>
    </div>
  );
}

type DS = { id: string; name: string; tokens: any; owned: boolean; visibility?: string; vellumOwned?: boolean; source?: string; origin?: string; draftVersion?: number | null; templateUsedAt?: string | null; purgeAt?: string | null };

export function DesignSystemsPage() {
  const [rows, setRows] = useState<DS[] | null>(null);
  const [presets, setPresets] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const [trash, setTrash] = useState(false);
  const [error, setError] = useState("");
  const nav = useNavigate();
  const { q } = useSearch();
  const { state } = useAuth();
  const { ask, node: confirmNode } = useConfirm();
  const viewingAs = !!state.impersonation;
  const needle = q.trim().toLowerCase();
  const shown = rows?.filter((d) => !needle || d.name.toLowerCase().includes(needle)) ?? null;
  const load = async () => {
    try {
      const r = await api(`/design-systems${trash ? "?trash=1" : ""}`);
      setRows(r.designSystems); setError("");
    } catch (e) { setError((e as Error).message); setRows([]); }
  };
  useEffect(() => { setRows(null); load(); }, [trash]);
  useEffect(() => { api("/design-systems/presets").then((r) => setPresets(r.presets)); }, []);
  const act = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); await load(); } catch (e) { setError((e as Error).message); } };
  const create = async (presetIndex: number, name: string) => {
    const r = await api("/design-systems", { body: { name, presetIndex } });
    nav(`/design-systems/${r.designSystem.id}`);
  };
  const moveToTrash = (d: DS) => act(async () => {
    if (!(await ask({ title: "Delete this design system?", body: <>“{d.name}” moves to the Trash for 30 days. Existing presentations keep their snapshot and still render. It is deleted for good after 30 days.</>, confirmLabel: "Delete", danger: true }))) return;
    await api(`/design-systems/${d.id}`, { method: "DELETE" });
  });
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Design systems</h1><p className="muted">Colors, type, logo, layout rhythm, motion and chart style. Presentations snapshot one when they're created.</p></div>
        {!trash && <div className="row"><Link className="btn" to="/import?mode=design"><Icon name="file-up" size={16} />Import from HTML</Link><button className="primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />New design system</button></div>}
      </header>
      <div className="tabs" role="tablist" aria-label="Design systems">
        <button role="tab" aria-selected={!trash} className={!trash ? "on" : ""} onClick={() => setTrash(false)}>Your systems</button>
        <button role="tab" aria-selected={trash} className={trash ? "on" : ""} onClick={() => setTrash(true)}><Icon name="trash-2" size={16} />Trash</button>
      </div>
      {error && <div className="error" role="alert">{error} <button className="small" onClick={load}>Retry</button></div>}
      {creating && !trash && (
        <div className="card">
          <div className="row between"><h3>Start from a preset</h3><button className="ghost small" onClick={() => setCreating(false)}>Cancel</button></div>
          <div className="grid presets">
            {presets.map((p) => (
              <button key={p.index} className="preset" onClick={() => create(p.index, p.name)}>
                <Swatches tokens={p.tokens} />
                <b>{p.name}</b><span className="muted small">{p.description}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {!rows && <p className="muted" role="status">Loading design systems…</p>}
      {trash && shown && (rows!.length === 0 ? <Empty icon="trash-2" title="Trash is empty"><p>Deleted design systems stay here for 30 days, then they're removed for good. Presentations that used them keep their snapshot.</p></Empty>
        : shown.length === 0 ? <Empty icon="search" title="No matches"><p>No design system in the trash matches “{q}”.</p></Empty> : (
        <div className="card flush table-wrap"><table className="admin-table">
          <thead><tr><th>Design system</th><th>Deleted forever on</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{shown.map((d) => (
            <tr key={d.id}><td><b>{d.name}</b></td>
              <td className="small">{d.purgeAt ? new Date(d.purgeAt).toLocaleDateString(undefined, { dateStyle: "medium" }) : ""}</td>
              <td className="actions">{!viewingAs && <><button className="small" onClick={() => act(() => api(`/design-systems/${d.id}/restore`, { method: "POST" }))}><Icon name="rotate-ccw" size={16} />Restore</button>
                <button className="ghost small danger" onClick={async () => { if (await ask({ title: "Delete forever?", body: <>“{d.name}” will be deleted permanently. Presentations that used it keep their snapshot. This cannot be undone.</>, confirmLabel: "Delete forever", danger: true })) act(() => api(`/design-systems/${d.id}?permanent=1`, { method: "DELETE" })); }}>Delete forever</button></>}</td></tr>
          ))}</tbody></table></div>
      ))}
      {!trash && rows && rows.length === 0 && !creating && <Empty icon="palette" title="No design systems yet"><p>Start from a preset and make it yours, or import one from an HTML deck.</p><button className="primary" onClick={() => setCreating(true)}>New design system</button></Empty>}
      {!trash && rows && rows.length > 0 && shown!.length === 0 && <Empty icon="search" title="No matches"><p>No design system name matches “{q}”.</p></Empty>}
      {!trash && <div className="grid cards">
        {shown?.map((d) => (
          <div key={d.id} className="deck-wrap">
            <Link to={`/design-systems/${d.id}`} className="ds-card">
              <Swatches tokens={d.tokens} />
              <div className="deck-meta"><span className="t"><b>{d.name}</b><span>{d.tokens.typography.headingFont} / {d.tokens.typography.bodyFont}</span></span><span className="pills">{d.visibility === "global" ? <em className="pill accent">{d.vellumOwned ? "Vellum template" : d.owned ? "Global · yours" : "Global"}</em> : d.source === "ingest" ? <em className="pill">Imported</em> : d.origin === "mcp" ? <em className="pill" title="Created from a connected app (MCP)">Connected app</em> : null}
                {d.owned && d.draftVersion ? <em className="pill accent" title="A connected app saved a draft. Open to review and activate.">Draft v{d.draftVersion}</em> : null}
                {d.owned && d.templateUsedAt ? <em className="pill" title="A Vellum admin copied this as a template for everyone">Used as template</em> : null}</span></div>
            </Link>
            {d.owned && !viewingAs && (
              <ActionMenu className="deck-menu" label={`Actions for ${d.name}`} items={[
                { label: "Delete", icon: "trash-2", danger: true, onClick: () => moveToTrash(d) },
              ]} />
            )}
          </div>
        ))}
      </div>}
      {confirmNode}
    </div>
  );
}
