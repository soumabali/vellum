import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { Icon, useConfirm } from "../ui";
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
  const { id } = useParams();
  const nav = useNavigate();
  const [ds, setDs] = useState<any>(null);
  const [tokens, setTokens] = useState<T>(null);
  const [html, setHtml] = useState("");
  const [msg, setMsg] = useState("");
  const [dirty, setDirty] = useState(false);
  const [packs, setPacks] = useState<{ id: string; name: string; kinds: string[] }[]>([]);
  const slideRef = useRef(0);

  useEffect(() => {
    api(`/design-systems/${id}`).then((r) => { setDs(r.designSystem); setTokens(r.designSystem.tokens); });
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
  const remove = async () => { if (await ask({ title: "Delete this design system?", body: "Existing presentations keep their snapshot.", confirmLabel: "Delete", danger: true })) { await api(`/design-systems/${id}`, { method: "DELETE" }); nav("/design-systems"); } };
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
        <div className="row between"><button className="ghost small" onClick={() => nav("/design-systems")}><Icon name="arrow-left" size={16} />Design systems</button><span className="muted small" role="status">{msg}</span></div>
        <input className="title-input" value={ds.name} onChange={(e) => { setDs({ ...ds, name: e.target.value }); setDirty(true); }} />
        <textarea className="desc" rows={2} value={ds.description} onChange={(e) => { setDs({ ...ds, description: e.target.value }); setDirty(true); }} placeholder="What is this system for?" />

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
        {ds.owned === false
          ? <div className="notice sticky-actions">Global design system (read-only). Use it for new presentations; changes here are not saved.</div>
          : <div className="row between sticky-actions"><button className="danger ghost" onClick={remove}>Delete</button><button className="primary" onClick={save} disabled={!dirty}>{dirty ? "Save design system" : "Saved"}</button></div>}
        {Array.isArray(ds.rules?.do) && (
          <details className="rules-box"><summary>Rules inferred from the HTML import</summary>
            {(["typography", "layout", "do", "dont"] as const).map((k) => Array.isArray(ds.rules[k]) && ds.rules[k].length > 0 && <div key={k}><h4>{{ typography: "Typography", layout: "Layout", do: "Do", dont: "Don't" }[k]}</h4><ul>{ds.rules[k].map((r: string, i: number) => <li key={i}>{r}</li>)}</ul></div>)}
          </details>
        )}
      </div>
      <div className="editor-preview">
        <div className="muted small">Live preview on a sample deck · click inside and use ← → to browse slides</div>
        <iframe title="Preview" className="preview-frame" srcDoc={html} sandbox="allow-scripts" />
      </div>
    {confirmNode}
    </div>
  );
}
