import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { Icon } from "../ui";

/** "Create from HTML upload": the original is stored as-is and only ever shown from the sandboxed content origin. */
export function ImportPage() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [file, setFile] = useState<File | null>(null);
  const [assets, setAssets] = useState<File[]>([]);
  const [mode, setMode] = useState(params.get("mode") === "design" ? "design" : "both");
  const [useAi, setUseAi] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true); setError("");
    const form = new FormData();
    form.append("file", file);
    for (const a of assets) form.append("assets", a);
    form.append("mode", mode);
    form.append("useAi", useAi ? "1" : "0");
    try {
      const r = await api("/uploads", { form });
      if (r.ingestId) nav(`/ingests/${r.ingestId}${r.presentationId ? `?deck=${r.presentationId}` : ""}${r.aiError ? `${r.presentationId ? "&" : "?"}note=${encodeURIComponent(r.aiError)}` : ""}`);
      else nav(`/studio/${r.presentationId}`);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  };
  return (
    <div className="page narrow-page">
      <header className="page-head"><div><h1>Create from HTML upload</h1><p className="muted">Bring an existing HTML deck. Vellum keeps the original untouched, shows it in a sandbox on a separate origin, and can learn its design system.</p></div></header>
      <form className="card stack" onSubmit={submit}>
        <label className="drop"><Icon name="file-up" size={24} />
          <input type="file" accept=".html,.htm,text/html" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
          <b>{file ? file.name : "Choose an .html file"}</b>
          <span className="muted small">{file ? `${(file.size / 1024).toFixed(0)} KB` : "Up to 10 MB. Inline images over 2 KB are moved to storage automatically."}</span>
        </label>
        <label>Extra files (optional)
          <input type="file" multiple accept=".css,.js,.mjs,.json,.png,.jpg,.jpeg,.gif,.webp,.avif,.svg,.woff,.woff2,.ttf,.otf,.mp4,.webm,.mp3" onChange={(e) => setAssets([...(e.target.files ?? [])])} />
          <span className="muted small">Stylesheets, images, fonts or scripts the HTML references by file name. 5 MB each, 25 MB total.</span>
        </label>
        <fieldset className="choices">
          <legend>What should Vellum do?</legend>
          {([["both", "Create a deck and propose a design system", "Recommended. You review the design system before it's saved."], ["deck", "Only create a deck", "Share the uploaded HTML with Vellum's draft / public / password links."], ["design", "Only learn the design system", "No deck is created."]] as const).map(([v, l, d]) => (
            <label key={v} className={`choice ${mode === v ? "on" : ""}`}><input type="radio" name="mode" checked={mode === v} onChange={() => setMode(v)} /><span><b>{l}</b><span className="muted small">{d}</span></span></label>
          ))}
        </fieldset>
        {mode !== "deck" && <label className="check"><input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} />Use my AI provider to name tokens and infer rules (only CSS measurements are sent, never the deck's text)</label>}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row end"><button type="button" className="ghost" onClick={() => nav(-1)}>Cancel</button><button className="primary" disabled={!file || busy}>{busy ? "Uploading and analyzing…" : <><Icon name="upload" size={16} />Upload</>}</button></div>
      </form>
    </div>
  );
}
