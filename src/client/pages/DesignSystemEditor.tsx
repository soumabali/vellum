import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../App";
import { ActionMenu, Icon, useConfirm } from "../ui";
import fonts from "../../shared/fonts.generated.json";
import motion from "../../shared/registry/motion.json";

const FONT_NAMES = Object.keys(fonts);
type T = any;

function set(obj: T, path: string, value: unknown): T {
  const [k, ...rest] = path.split(".");
  return { ...obj, [k]: rest.length ? set(obj[k], rest.join("."), value) : value };
}

export function DesignSystemEditor() {
  const { ask, node: confirmNode } = useConfirm();
  const { state } = useAuth();
  const viewingAs = !!state.impersonation;
  const { id } = useParams();
  const nav = useNavigate();
  const [ds, setDs] = useState<any>(null);
  const [tokens, setTokens] = useState<T>(null);
  const [html, setHtml] = useState("");
  const [msg, setMsg] = useState("");
  const [dirty, setDirty] = useState(false);
  const [packs, setPacks] = useState<{ id: string; name: string; kinds: string[] }[]>([]);
  const slideRef = useRef(0);
  const [versions, setVersions] = useState<any[]>([]);
  const [viewing, setViewing] = useState<any>(null);
  const loadVersions = () => api(`/design-systems/${id}/versions`).then((r) => setVersions(r.versions)).catch(() => setVersions([]));
  const load = () => api(`/design-systems/${id}`).then((r) => { setDs(r.designSystem); setTokens(r.designSystem.tokens); setDirty(false); setViewing(null); if (r.designSystem.owned !== false) loadVersions(); });

  useEffect(() => {
    load();
    api("/assets/catalog").then((r) => setPacks(r.packs.filter((p: any) => p.kinds.includes("icon"))));
    const onMsg = (e: MessageEvent) => { if (e.data?.type === "vellum:slide") slideRef.current = e.data.index; };
    addEventListener("message", onMsg);
    return () => removeEventListener("message", onMsg);
  }, [id]);

  useEffect(() => {
    if (!tokens) return;
    const ctrl = setTimeout(async () => {
      const res = await fetch("/api/design-systems/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tokens, start: slideRef.current }) });
      setHtml(await res.text());
    }, 250);
    return () => clearTimeout(ctrl);
  }, [tokens]);

  if (!tokens) return <div className="page muted">Loading…</div>;
  const up = (path: string, v: unknown) => { setTokens((t: T) => set(t, path, v)); setDirty(true); };
  const save = async () => {
    try { await api(`/design-systems/${id}`, { method: "PUT", body: { name: ds.name, description: ds.description, tokens } }); setDirty(false); setMsg("Saved"); setTimeout(() => setMsg(""), 1800); }
    catch (e) { setMsg((e as Error).message); }
  };
  const draft = ds.draftVersion ? versions.find((v) => v.version === ds.draftVersion) : null;
  const view = (v: any) => { if (dirty) { setMsg("Save or undo your changes first"); return; } setViewing(v); setTokens(v.tokens); };
  const back = () => { setViewing(null); setTokens(ds.tokens); };
  const activate = async (v: any) => {
    const isDraft = v.version === ds.draftVersion;
    if (!(await ask({ title: isDraft ? `Activate draft v${v.version}?` : `Restore version ${v.version}?`, body: isDraft ? "New presentations will use it. Existing presentations keep their snapshot." : "It becomes the active version again (saved as a new version). A pending draft stays pending.", confirmLabel: isDraft ? "Activate" : "Restore" }))) return;
    try { await api(`/design-systems/${id}/versions/${v.version}/activate`, { method: "POST" }); setMsg(isDraft ? "Draft activated" : `Version ${v.version} restored`); await load(); } catch (e) { setMsg((e as Error).message); }
  };
  const discard = async () => {
    if (!(await ask({ title: "Discard the draft?", body: "It stays in the version history, but is no longer pending.", confirmLabel: "Discard draft", danger: true }))) return;
    try { await api(`/design-systems/${id}/draft/discard`, { method: "POST" }); setMsg("Draft discarded"); await load(); } catch (e) { setMsg((e as Error).message); }
  };
  const sourceLabel = (v: any) => ({ backfill: "Before history", create: "Created", app: "Edited in Vellum", mcp: `From ${v.createdBy || "a connected app"}`, restore: v.note || "Restored", ingest: "From HTML import", template: "Vellum template copy" } as Record<string, string>)[v.source] ?? v.source;
  const rules = viewing ? viewing.rules : ds.rules;
  const canDelete = ds?.owned !== false && !viewingAs;
  const remove = async () => {
    if (!(await ask({ title: "Delete this design system?", body: <>“{ds.name}” moves to the Trash for 30 days. Existing presentations keep their snapshot and still render. It is deleted for good after 30 days.</>, confirmLabel: "Delete", danger: true }))) return;
    await api(`/design-systems/${id}`, { method: "DELETE" });
    nav("/design-systems");
  };
  const upload = async (kind: "logo_light" | "logo_dark", file: File) => {
    const form = new FormData(); form.append("file", file); form.append("kind", kind);
    try { const r = await api(`/design-systems/${id}/assets`, { form }); up(kind === "logo_light" ? "logo.lightUrl" : "logo.darkUrl", r.url); }
    catch (e) { setMsg((e as Error).message); }
  };

  const Color = ({ path, label }: { path: string; label: string }) => {
    const v = path.split(".").reduce((o, k) => o[k], tokens);
    return <label className="color"><input type="color" value={v} onChange={(e) => up(path, e.target.value)} /><span>{label}<code>{v}</code></span></label>;
  };
  const Num = ({ path, label, min, max, step = 1 }: { path: string; label: string; min: number; max: number; step?: number }) => {
    const v = path.split(".").reduce((o, k) => o[k], tokens);
    return <label className="range">{label}<input type="range" min={min} max={max} step={step} value={v} onChange={(e) => up(path, Number(e.target.value))} /><code>{v}</code></label>;
  };
  const Sel = ({ path, label, options }: { path: string; label: string; options: (string | [string, string])[] }) => {
    const v = path.split(".").reduce((o, k) => o[k], tokens);
    return <label>{label}<select value={String(v)} onChange={(e) => up(path, typeof v === "number" ? Number(e.target.value) : e.target.value)}>{options.map((o) => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return <option key={val} value={val}>{lab}</option>; })}</select></label>;
  };
  const Check = ({ path, label }: { path: string; label: string }) => {
    const v = path.split(".").reduce((o, k) => o[k], tokens);
    return <label className="check"><input type="checkbox" checked={!!v} onChange={(e) => up(path, e.target.checked)} />{label}</label>;
  };

  return (
    <div className="editor">
      <div className="editor-form">
        <div className="row between"><button className="ghost small" onClick={() => nav("/design-systems")}><Icon name="arrow-left" size={16} />Design systems</button>
          <div className="row">{canDelete && <ActionMenu label={`Actions for ${ds.name}`} items={[{ label: "Delete", icon: "trash-2", danger: true, onClick: remove }]} />}
            <span className="muted small" role="status">{msg}</span></div></div>
        {(ds.origin === "mcp" || ds.templateUsedAt || ds.vellumOwned) && <div className="row">
          {ds.origin === "mcp" && <span className="pill"><Icon name="plug" size={12} />Made with a connected app</span>}
          {ds.templateUsedAt && <span className="pill accent" title="A Vellum admin copied this design system as a template for everyone. Your edits don't change that copy."><Icon name="sparkles" size={12} />Used as a Vellum template</span>}
          {ds.vellumOwned && <span className="pill accent">Vellum template</span>}
        </div>}
        {draft && !viewing && ds.owned !== false && (
          <div className="draft-banner" role="status">
            <div><b>Draft v{draft.version} is waiting</b><span className="muted small">{sourceLabel(draft)}{draft.note ? ` · ${draft.note}` : ""} · {new Date(draft.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. Presentations use v{ds.activeVersion} until you activate it.</span></div>
            <div className="row"><button className="small" onClick={() => view(draft)}><Icon name="eye" size={16} />Preview</button><button className="small ghost" onClick={discard}>Discard</button><button className="small primary" onClick={() => activate(draft)}>Activate</button></div>
          </div>)}
        {viewing && (
          <div className="draft-banner viewing" role="status">
            <div><b>Previewing version {viewing.version}{viewing.version === ds.draftVersion ? " (draft)" : viewing.version === ds.activeVersion ? " (active)" : ""}</b><span className="muted small">{sourceLabel(viewing)}. Read-only; activate or restore to use it.</span></div>
            <div className="row"><button className="small ghost" onClick={back}><Icon name="arrow-left" size={16} />Back to active</button>{viewing.version !== ds.activeVersion && <button className="small primary" onClick={() => activate(viewing)}>{viewing.version === ds.draftVersion ? "Activate" : "Restore"}</button>}</div>
          </div>)}
        <fieldset className="plain" disabled={!!viewing}>
        <input className="title-input" value={viewing ? viewing.name : ds.name} onChange={(e) => { setDs({ ...ds, name: e.target.value }); setDirty(true); }} />
        <textarea className="desc" rows={2} value={viewing ? viewing.description : ds.description} onChange={(e) => { setDs({ ...ds, description: e.target.value }); setDirty(true); }} placeholder="What is this system for?" />

        <section><h4>Colors</h4>
          <div className="colors"><Color path="colors.background" label="Background" /><Color path="colors.surface" label="Surface / cards" /><Color path="colors.text" label="Text" /><Color path="colors.muted" label="Muted text" /><Color path="colors.accent" label="Accent" /><Color path="colors.accentContrast" label="Text on accent" /></div>
          <div className="chart-colors"><span className="muted small">Chart palette</span>
            {tokens.colors.chart.map((c: string, i: number) => <input key={i} type="color" value={c} onChange={(e) => up("colors.chart", tokens.colors.chart.map((x: string, j: number) => (j === i ? e.target.value : x)))} />)}
            {tokens.colors.chart.length < 6 && <button className="ghost small" onClick={() => up("colors.chart", [...tokens.colors.chart, "#888888"])}>+</button>}
            {tokens.colors.chart.length > 3 && <button className="ghost small" onClick={() => up("colors.chart", tokens.colors.chart.slice(0, -1))}>−</button>}
          </div>
        </section>
        <section><h4>Typography</h4><p className="muted small">Fonts are self-hosted (no Google Fonts on public pages).</p>
          <div className="two"><Sel path="typography.headingFont" label="Heading font" options={FONT_NAMES} /><Sel path="typography.bodyFont" label="Body font" options={FONT_NAMES} /></div>
          <div className="two"><Sel path="typography.headingWeight" label="Heading weight" options={["300", "400", "500", "600", "700", "800"]} /><Sel path="typography.bodyWeight" label="Body weight" options={["300", "400", "500"]} /></div>
          <Num path="typography.baseSize" label="Base size (px)" min={22} max={40} />
          <Num path="typography.scale" label="Type scale" min={1.15} max={1.5} step={0.005} />
          <Num path="typography.headingTracking" label="Heading tracking (em)" min={-0.06} max={0.04} step={0.005} />
          <Sel path="typography.headingCase" label="Heading case" options={[["none", "As written"], ["uppercase", "UPPERCASE"]]} />
        </section>
        <section><h4>Logo</h4>
          <div className="two">
            <label>Light logo (for dark backgrounds)<input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && upload("logo_light", e.target.files[0])} />{tokens.logo.lightUrl && <img className="logo-prev dark" src={tokens.logo.lightUrl} />}</label>
            <label>Dark logo (for light backgrounds)<input type="file" accept="image/*" onChange={(e) => e.target.files?.[0] && upload("logo_dark", e.target.files[0])} />{tokens.logo.darkUrl && <img className="logo-prev" src={tokens.logo.darkUrl} />}</label>
          </div>
          <div className="two"><Sel path="logo.placement" label="Show logo" options={[["all", "Every slide"], ["title_only", "Title & closing only"], ["none", "Never"]]} /><Sel path="logo.position" label="Position" options={["top-left", "top-right", "bottom-left", "bottom-right"]} /></div>
          <Num path="logo.height" label="Logo height" min={20} max={120} />
        </section>
        <section><h4>Layout</h4>
          <div className="two"><Sel path="layout.aspect" label="Aspect ratio" options={["16:9"]} /><Sel path="layout.density" label="Density" options={["compact", "comfortable", "airy"]} /></div>
          <Num path="layout.margin" label="Margin (px @1920)" min={48} max={180} />
          <Num path="layout.radius" label="Corner radius" min={0} max={40} />
        </section>
        <section><h4>Motion</h4>
          <div className="two"><Sel path="motion.transition" label="Default transition" options={motion.map((m) => [m.id, m.name] as [string, string])} /><Check path="motion.stagger" label="Stagger element entrances" /></div>
          <Num path="motion.duration" label="Duration (ms)" min={0} max={1500} step={50} />
          <p className="muted small">Viewers with "reduce motion" enabled get no animation.</p>
        </section>
        <section><h4>Icons, charts & images</h4>
          <div className="two"><Sel path="icons.pack" label="Icon pack" options={packs.map((p) => [p.id, p.name] as [string, string])} /><Sel path="icons.style" label="Icon style" options={["outline", "solid", "duotone"]} /></div>
          <div className="two"><Sel path="charts.style" label="Chart style" options={["minimal", "bold", "soft"]} /><Sel path="charts.engine" label="Chart engine" options={[["svg", "Built-in SVG (no JS)"], ["chartjs", "Chart.js"]]} /></div>
          <div className="two"><Check path="charts.gridlines" label="Gridlines" /><Check path="charts.showValues" label="Value labels" /></div>
          <div className="two"><Sel path="images.overlay" label="Image overlay" options={["none", "gradient", "tint"]} /><Check path="images.grayscale" label="Grayscale images" /></div>
          <Num path="images.radius" label="Image radius" min={0} max={48} />
        </section>
        <section><h4>Slide chrome & background</h4>
          <div className="two"><Check path="chrome.pageNumbers" label="Page numbers" /><Check path="chrome.progressBar" label="Progress bar" /></div>
          <label>Footer text<input value={tokens.chrome.footerText} maxLength={80} onChange={(e) => up("chrome.footerText", e.target.value)} placeholder="e.g. Confidential · Acme" /></label>
          <div className="two"><Sel path="background.texture" label="Background texture" options={["none", "glow", "grain", "dots", "grid"]} /><Check path="background.accentSlides" label="Accent color on section & closing slides" /></div>
        </section>
        </fieldset>
        {viewing ? null : ds.owned === false
          ? <div className="notice sticky-actions">Global design system (read-only). Use it for new presentations; changes here are not saved.</div>
          : <div className="row between sticky-actions">{canDelete ? <button className="danger ghost" onClick={remove}>Delete</button> : <span />}
            {!viewingAs && <button className="primary" onClick={save} disabled={!dirty}>{dirty ? "Save design system" : "Saved"}</button>}</div>}
        {(["typography", "layout", "do", "dont", "voice"] as const).some((k) => Array.isArray(rules?.[k]) && rules[k].length > 0) || (Array.isArray(rules?.components) && rules.components.length > 0) ? (
          <details className="rules-box"><summary>Rules & components</summary>
            {(["typography", "layout", "do", "dont", "voice"] as const).map((k) => Array.isArray(rules[k]) && rules[k].length > 0 && <div key={k}><h4>{{ typography: "Typography", layout: "Layout", do: "Do", dont: "Don't", voice: "Voice" }[k]}</h4><ul>{rules[k].map((r: string, i: number) => <li key={i}>{r}</li>)}</ul></div>)}
            {Array.isArray(rules.components) && rules.components.length > 0 && <div><h4>Components</h4><ul>{rules.components.map((c: any, i: number) => <li key={i}><b>{c.name}</b>: {c.description}{c.usage ? <span className="muted"> ({c.usage})</span> : null}</li>)}</ul></div>}
          </details>) : null}
        {ds.owned !== false && versions.length > 0 && (
          <details className="rules-box versions"><summary><Icon name="history" size={16} />Version history ({versions.length})</summary>
            <ol className="version-list">{versions.map((v) => (
              <li key={v.version} className={viewing?.version === v.version ? "on" : ""}>
                <div><b>v{v.version}</b>{v.version === ds.activeVersion && <span className="pill accent">Active</span>}{v.version === ds.draftVersion && <span className="pill">Draft</span>}
                  <span className="muted small">{sourceLabel(v)}{v.note && v.source !== "restore" ? ` · ${v.note}` : ""} · {new Date(v.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</span></div>
                <div className="row"><button className="ghost small" onClick={() => view(v)} aria-label={`Preview version ${v.version}`}>Preview</button>
                  {v.version !== ds.activeVersion && <button className="ghost small" onClick={() => activate(v)}>{v.version === ds.draftVersion ? "Activate" : "Restore"}</button>}</div>
              </li>))}</ol>
          </details>)}
      </div>
      <div className="editor-preview">
        <div className="muted small">Live preview on a sample deck · click inside and use ← → to browse slides</div>
        <iframe title="Preview" className="preview-frame" srcDoc={html} sandbox="allow-scripts" />
      </div>
    {confirmNode}
    </div>
  );
}
