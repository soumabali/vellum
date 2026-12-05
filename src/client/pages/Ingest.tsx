import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";

/** Preview + approve a design system proposed from an uploaded HTML deck. Nothing is saved until Approve. */
export function IngestPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [d, setD] = useState<any>(null);
  const [name, setName] = useState("");
  const [html, setHtml] = useState("");
  const [view, setView] = useState<"vellum" | "original">("vellum");
  const [error, setError] = useState("");
  useEffect(() => { api(`/ingests/${id}`).then((r) => { setD(r); setName(r.ingest.proposal.name); }).catch((e) => setError(e.message)); }, [id]);
  useEffect(() => {
    if (!d) return;
    fetch("/api/design-systems/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens: d.ingest.proposal.tokens }) }).then((r) => r.text()).then(setHtml);
  }, [d]);
  if (error) return <div className="page"><div className="error" role="alert">{error}</div></div>;
  if (!d) return <div className="center-screen muted">Analyzing…</div>;
  const prop = d.ingest.proposal, t = prop.tokens, rules = prop.rules ?? {}, x = d.extracted;
  const deckId = params.get("deck");
  const approve = async () => {
    try { const r = await api(`/ingests/${id}/approve`, { body: { name } }); nav(`/design-systems/${r.designSystem.id}`); } catch (e) { setError((e as Error).message); }
  };
  const discard = async () => { await api(`/ingests/${id}/discard`, { method: "POST" }); nav(deckId ? `/studio/${deckId}` : "/design-systems"); };
  const pending = d.ingest.status === "pending";
  return (
    <div className="page ingest">
      <header className="page-head">
        <div><p className="eyebrow">Design system from {d.upload.name}</p><h1>Review before saving</h1>
          <p className="muted">{d.ingest.aiUsed ? "Measured from the CSS, then named and described by your AI provider." : "Measured deterministically from the CSS."} It stays private unless an admin promotes it.</p></div>
        <div className="row">
          {deckId && <Link className="btn ghost" to={`/studio/${deckId}`}>Open the uploaded deck</Link>}
          {pending ? <><button className="ghost" onClick={discard}>Discard</button><button className="primary" onClick={approve}>Approve and save</button></> : <span className="badge">{d.ingest.status}</span>}
        </div>
      </header>
      {params.get("note") && <div className="notice">{params.get("note")}</div>}
      <div className="ingest-grid">
        <section className="card stack">
          <label>Name<input value={name} onChange={(e) => setName(e.target.value)} disabled={!pending} /></label>
          <p className="muted small">{prop.description}</p>
          <h4>Palette</h4>
          <div className="token-swatches">
            {(["background", "surface", "text", "muted", "accent"] as const).map((k) => <div key={k} className="tsw"><i style={{ background: t.colors[k] }} /><span>{k}</span><code>{t.colors[k]}</code></div>)}
          </div>
          <div className="palette wide" title="All colors found in the CSS">{x.colors.map((c: any) => <i key={c.value} title={`${c.value} · ${c.count}×`} style={{ background: c.value }} />)}</div>
          <h4>Type</h4>
          <div className="type-spec">
            <div style={{ fontFamily: `"${t.typography.headingFont}"`, fontWeight: t.typography.headingWeight, letterSpacing: `${t.typography.headingTracking}em` }} className="type-h">{t.typography.headingFont}</div>
            <div style={{ fontFamily: `"${t.typography.bodyFont}"` }} className="muted">{t.typography.bodyFont} · base {t.typography.baseSize}px · ratio {t.typography.scale}</div>
            {rules.originalFonts?.headingFont && <div className="muted small">Original: {[rules.originalFonts.headingFont, rules.originalFonts.bodyFont].filter(Boolean).join(" / ")} (mapped to the closest installed fonts)</div>}
            <div className="scale">{x.typeScale.map((s: any) => <span key={s.px}>{s.px}</span>)}</div>
          </div>
          <h4>Shape &amp; rhythm</h4>
          <p className="small">Radius {t.layout.radius}px · margin {t.layout.margin}px · {t.layout.density} · {x.cssVars.length} CSS variables · spacing {x.spacing.slice(0, 5).map((s: any) => s.value).join(" / ")}px</p>
          {(["typography", "layout", "do", "dont"] as const).map((k) => Array.isArray(rules[k]) && rules[k].length > 0 && (
            <div key={k}><h4>{{ typography: "Typography rules", layout: "Layout patterns", do: "Do", dont: "Don't" }[k]}</h4><ul className="rules">{rules[k].map((r: string, i: number) => <li key={i}>{r}</li>)}</ul></div>
          ))}
          {d.insight && <p className="muted small">Quality score {d.insight.qualityScore}/100 · logged as a design insight (patterns only).</p>}
        </section>
        <section className="preview-col">
          <div className="tabs small">
            <button className={view === "vellum" ? "on" : ""} onClick={() => setView("vellum")}>As a Vellum design system</button>
            <button className={view === "original" ? "on" : ""} onClick={() => setView("original")} disabled={!d.contentUrl}>Original upload</button>
          </div>
          {view === "vellum"
            ? <iframe className="ds-preview" title="Design system preview" srcDoc={html} sandbox="allow-scripts" />
            : <iframe className="ds-preview" title="Original upload (sandboxed, separate origin)" src={d.contentUrl} sandbox="allow-scripts allow-popups" referrerPolicy="no-referrer" />}
          <p className="muted small">{view === "vellum" ? "Sample slides rendered with the proposed tokens." : "Served from the isolated content origin; scripts run in a sandbox with no access to Vellum."}</p>
        </section>
      </div>
    </div>
  );
}
