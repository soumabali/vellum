import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";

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
  useEffect(() => { api("/design-systems").then((r) => setRows(r.designSystems)); api("/design-systems/presets").then((r) => setPresets(r.presets)); }, []);
  const create = async (presetIndex: number, name: string) => {
    const r = await api("/design-systems", { body: { name, presetIndex } });
    nav(`/design-systems/${r.designSystem.id}`);
  };
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>Design systems</h1><p className="muted">Colors, type, logo, layout rhythm, motion and chart style. Presentations snapshot one when they're created.</p></div>
        <div className="row"><Link className="btn ghost" to="/import?mode=design">Import from HTML</Link><button className="primary" onClick={() => setCreating(true)}>New design system</button></div>
      </header>
      {rows && rows.length === 0 && !creating && <div className="empty card"><h3>No design systems yet</h3><p className="muted">Start from a preset and make it yours.</p><button className="primary" onClick={() => setCreating(true)}>New design system</button></div>}
      {creating && (
        <div className="card">
          <h3>Start from a preset</h3>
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
        {rows?.map((d) => (
          <Link key={d.id} to={`/design-systems/${d.id}`} className="ds-card">
            <Swatches tokens={d.tokens} />
            <div className="deck-meta"><b>{d.name}</b><span className="muted small">{d.visibility === "global" ? <em className="pill">{d.owned ? "Global · yours" : "Global"}</em> : d.source === "ingest" ? "Imported" : d.tokens.typography.headingFont}</span></div>
          </Link>
        ))}
      </div>
    </div>
  );
}
