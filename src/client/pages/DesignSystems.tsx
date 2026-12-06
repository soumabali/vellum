import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useSearch } from "../App";
import { Empty, Icon } from "../ui";

export function Swatches({ tokens }: { tokens: any }) {
  const c = tokens.colors;
  return (
    <div className="swatches" style={{ background: c.background }}>
      <span className="sw-type" style={{ color: c.text, fontFamily: `"${tokens.typography.headingFont}", serif` }}>Aa</span>
      <div className="sw-row">{[c.accent, ...c.chart.slice(1, 4), c.surface].map((x: string, i: number) => <i key={i} style={{ background: x }} />)}</div>
    </div>
  );
}

export function DesignSystemsPage() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [presets, setPresets] = useState<any[]>([]);
  const [creating, setCreating] = useState(false);
  const nav = useNavigate();
  const { q } = useSearch();
  const needle = q.trim().toLowerCase();
  const shown = rows?.filter((d) => !needle || d.name.toLowerCase().includes(needle)) ?? null;
  useEffect(() => { api("/design-systems").then((r) => setRows(r.designSystems)); api("/design-systems/presets").then((r) => setPresets(r.presets)); }, []);
  const create = async (presetIndex: number, name: string) => {
    const r = await api("/design-systems", { body: { name, presetIndex } });
    nav(`/design-systems/${r.designSystem.id}`);
  };
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Design systems</h1><p className="muted">Colors, type, logo, layout rhythm, motion and chart style. Presentations snapshot one when they're created.</p></div>
        <div className="row"><Link className="btn" to="/import?mode=design"><Icon name="file-up" size={16} />Import from HTML</Link><button className="primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />New design system</button></div>
      </header>
      {rows && rows.length === 0 && !creating && <Empty icon="palette" title="No design systems yet"><p>Start from a preset and make it yours, or import one from an HTML deck.</p><button className="primary" onClick={() => setCreating(true)}>New design system</button></Empty>}
      {rows && rows.length > 0 && shown!.length === 0 && <Empty icon="search" title="No matches"><p>No design system name matches “{q}”.</p></Empty>}
      {creating && (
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
      <div className="grid cards">
        {shown?.map((d) => (
          <Link key={d.id} to={`/design-systems/${d.id}`} className="ds-card">
            <Swatches tokens={d.tokens} />
            <div className="deck-meta"><span className="t"><b>{d.name}</b><span>{d.tokens.typography.headingFont} / {d.tokens.typography.bodyFont}</span></span><span className="pills">{d.visibility === "global" ? <em className="pill accent">{d.vellumOwned ? "Vellum template" : d.owned ? "Global · yours" : "Global"}</em> : d.source === "ingest" ? <em className="pill">Imported</em> : d.origin === "mcp" ? <em className="pill" title="Created from a connected app (MCP)">Connected app</em> : null}
              {d.owned && d.draftVersion ? <em className="pill accent" title="A connected app saved a draft. Open to review and activate.">Draft v{d.draftVersion}</em> : null}
              {d.owned && d.templateUsedAt ? <em className="pill" title="A Vellum admin copied this as a template for everyone">Used as template</em> : null}</span></div>
          </Link>
        ))}
      </div>
    </div>
  );
}
