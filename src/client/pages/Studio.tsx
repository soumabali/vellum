import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useAuth } from "../App";
import { STATUS_LABEL } from "./Presentations";

type Msg = { id: string; seq: number; role: "user" | "assistant"; content: string; meta: any; pending?: boolean };
type Data = { presentation: any; messages: Msg[]; files: any[]; revisions: { current: number; min: number; max: number } };

const SUGGESTIONS = [
  "Create a 10-slide pitch for a boutique coffee roastery in Bali raising $500K: problem, market size, traction (1,200 subscribers, 38% monthly growth), team, use of funds.",
  "Turn my attached notes into a crisp 8-slide update for leadership.",
];

export function StudioPage() {
  const { id } = useParams();
  const [data, setData] = useState<Data | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ msg: string; code?: string } | null>(null);
  const [slideIdx, setSlideIdx] = useState(0);
  const [images, setImages] = useState<string[]>([]);
  const [toast, setToast] = useState("");
  const [share, setShare] = useState(false);
  const [converting, setConverting] = useState(false);
  const { state } = useAuth();
  const readOnly = !!state.impersonation;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const idxRef = useRef(0);

  const load = async () => setData(await api<Data>(`/presentations/${id}`));
  useEffect(() => { load(); }, [id]);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      if (e.data?.type === "vellum:slide") { idxRef.current = e.data.index; setSlideIdx(e.data.index); }
    };
    addEventListener("message", onMsg);
    return () => removeEventListener("message", onMsg);
  }, []);
  useEffect(() => { listRef.current?.scrollTo({ top: 1e9, behavior: "smooth" }); }, [data?.messages.length, busy]);
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(""), 2200); };

  if (!data) return <div className="center-screen muted">Loading studio…</div>;
  const p = data.presentation;
  const slides: any[] = p.document.slides;
  const activeId = slides[Math.min(slideIdx, slides.length - 1)]?.id;
  const previewSrc = `/api/presentations/${id}/preview?start=${Math.min(idxRef.current, Math.max(0, slides.length - 1))}&rev=${p.revision}&u=${encodeURIComponent(p.updatedAt)}`;
  const goto = (i: number) => frameRef.current?.contentWindow?.postMessage({ type: "vellum:goto", index: i }, "*");

  const act = async (fn: () => Promise<any>, ok?: string) => {
    setError(null);
    try { const r = await fn(); if (r?.presentation) setData(r); if (ok) flash(ok); return r; }
    catch (e) { setError({ msg: (e as Error).message }); }
  };

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const msg = text.trim();
    if (!msg || busy) return;
    setBusy(true); setError(null); setText("");
    const optimistic: Msg = { id: "tmp", seq: 1e9, role: "user", content: msg, meta: {}, pending: true };
    setData({ ...data, messages: [...data.messages, optimistic] });
    try {
      const r = await api(`/presentations/${id}/chat`, { body: { text: msg, activeSlideIds: activeId ? [activeId] : [], images } });
      setImages([]);
      setData(r);
    } catch (err) {
      const ae = err as ApiError;
      if (ae.data?.presentation) setData(ae.data); else { setData({ ...data }); setText(msg); }
      setError({ msg: ae.message, code: ae.data?.code });
    } finally { setBusy(false); }
  };

  const attachFile = async (file: File) => {
    const form = new FormData(); form.append("file", file);
    await act(async () => { await api(`/presentations/${id}/files`, { form }); await load(); }, `Attached ${file.name}`);
  };
  const attachImage = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => setImages((xs) => [...xs, String(reader.result)].slice(-2));
    reader.readAsDataURL(file);
  };
  const uploadSlideImage = async (file: File) => {
    const form = new FormData(); form.append("file", file);
    const r = await act(() => api("/media", { form }));
    if (r?.url) setText((t) => `${t}${t ? "\n" : ""}Use this image on the current slide (image + text layout): ${r.url}`);
  };
  const publicUrl = `${location.origin}/p/${p.slug}`;
  const isHtml = p.sourceKind === "html";
  const deleted = p.status === "deleted";
  const convert = async () => {
    setConverting(true); setError(null);
    try { setData(await api(`/presentations/${id}/convert`, { method: "POST" })); flash("Converted to Vellum slides"); }
    catch (err) { const ae = err as ApiError; if (ae.data?.presentation) setData(ae.data); setError({ msg: ae.message, code: ae.data?.code }); }
    finally { setConverting(false); }
  };
  const canUndo = data.revisions.current > data.revisions.min;
  const canRedo = data.revisions.current < data.revisions.max;

  return (
    <div className="studio">
      <header className="studio-top">
        <Link to="/" className="ghost small">← Decks</Link>
        <input className="deck-title" defaultValue={p.title} key={p.title} onBlur={(e) => e.target.value.trim() && e.target.value !== p.title && act(() => api(`/presentations/${id}`, { method: "PATCH", body: { title: e.target.value.trim() } }), "Renamed")} />
        <span className={`status ${p.status}`}>{STATUS_LABEL[p.status] ?? p.status}</span>
        {isHtml && <span className="badge">Uploaded HTML</span>}
        <div className="spacer" />
        <span className="muted small rev">rev {data.revisions.current}</span>
        <button className="ghost small" disabled={!canUndo} onClick={() => act(() => api(`/presentations/${id}/undo`, { method: "POST" }), "Undone")} title="Undo last change">↶ Undo</button>
        <button className="ghost small" disabled={!canRedo} onClick={() => act(() => api(`/presentations/${id}/redo`, { method: "POST" }), "Redone")} title="Redo">↷ Redo</button>
        <button className="ghost small" onClick={() => act(() => api(`/presentations/${id}/save`, { body: { label: "Saved checkpoint" } }), "Checkpoint saved")}>Save</button>
        <a className="ghost small btn" href={isHtml ? p.contentUrl : `/api/presentations/${id}/preview`} target="_blank" rel="noreferrer">Present</a>
        {p.status !== "draft" && !deleted && <button className="ghost small" onClick={() => { navigator.clipboard?.writeText(publicUrl); flash("Link copied"); }}>Copy link</button>}
        {(p.status === "public" || p.status === "password") && !isHtml && p.publishedRevision !== p.revision && <button className="small" onClick={() => act(() => api(`/presentations/${id}/publish`, { method: "POST" }), "Shared link updated")}>Update link</button>}
        <button className="primary small" disabled={deleted} onClick={() => setShare(true)}>Share</button>
      </header>

      {deleted && <div className="notice bar">This presentation is in the Trash. <button className="small" onClick={() => act(() => api(`/presentations/${id}/restore`, { method: "POST" }), "Restored")}>Restore</button></div>}
      <div className="studio-body">
        <aside className="outline">
          <div className="outline-head muted small">{isHtml ? "Uploaded HTML" : `${slides.length} slides`}</div>
          {slides.map((s, i) => (
            <button key={s.id} className={`ol-item ${i === slideIdx ? "on" : ""}`} onClick={() => goto(i)}>
              <span className="ol-n">{i + 1}</span>
              <span className="ol-t">{(s.title ?? s.blocks?.find((b: { text?: string }) => b.text)?.text ?? s.quote?.text ?? s.layout).replace(/\*/g, "")}</span>
              <span className="ol-l">{s.layout.replace("_", " ")}</span>
            </button>
          ))}
          {!slides.length && <p className="muted small pad">{isHtml ? "Shown as uploaded. Convert to Vellum format to get editable slides." : "Slides appear here once the chat drafts them."}</p>}
        </aside>

        <section className="stage-wrap">
          {isHtml ? (
            <>
              {/* Uploaded HTML only ever runs on the separate content origin, inside a sandbox without allow-same-origin. */}
              <iframe title="Uploaded HTML (sandboxed, separate origin)" className="preview-frame" src={p.contentUrl ?? "about:blank"} sandbox="allow-scripts allow-popups" referrerPolicy="no-referrer" allowFullScreen />
              <div className="stage-hint muted small">Original upload, shown as-is from the isolated content origin. Convert it to edit slides with chat.</div>
            </>
          ) : (
            <>
              <iframe ref={frameRef} key={previewSrc} title="Slide preview" className="preview-frame" src={previewSrc} sandbox="allow-scripts allow-popups" />
              <div className="stage-hint muted small">Preview of revision {p.revision}. ← → or click the outline to move between slides. The chat edits the slide you're viewing by default.</div>
            </>
          )}
        </section>

        <aside className="chat">
          <div className="chat-list" ref={listRef}>
            {isHtml && (
              <div className="chat-empty">
                <h3>Uploaded HTML deck</h3>
                <p className="muted small">It's shared exactly as uploaded, with the same draft / public / password links. To edit it with chat, convert it: your AI provider rebuilds every slide as native Vellum slides using this deck's imported design system. The original upload is kept.</p>
                <button className="primary" disabled={converting || readOnly} onClick={convert}>{converting ? "Converting…" : "Convert to Vellum format"}</button>
              </div>
            )}
            {!isHtml && data.messages.length === 0 && (
              <div className="chat-empty">
                <h3>Describe your presentation</h3>
                <p className="muted small">Who is it for, what should they walk away with, and the facts or numbers to include. Attach notes as text files. Vellum returns structured changes; the renderer does the design.</p>
                {SUGGESTIONS.map((s) => <button key={s} className="suggestion" onClick={() => setText(s)}>{s}</button>)}
              </div>
            )}
            {data.messages.map((m) => (
              <div key={m.id + m.seq} className={`msg ${m.role}${m.pending ? " pending" : ""}${m.meta?.error ? " err" : ""}`}>
                <div className="bubble">{m.content}</div>
                {m.role === "assistant" && (m.meta?.revision || m.meta?.usage) && (
                  <div className="msg-meta">
                    {m.meta.revision ? <span>Saved as revision {m.meta.revision} · {m.meta.ops} change{m.meta.ops === 1 ? "" : "s"}</span> : <span>No changes made</span>}
                    {m.meta.usage?.inputTokens ? <span title="input / cached / output tokens">{m.meta.usage.inputTokens.toLocaleString()} in{m.meta.usage.cachedTokens ? ` (${m.meta.usage.cachedTokens.toLocaleString()} cached)` : ""} · {m.meta.usage.outputTokens.toLocaleString()} out</span> : null}
                  </div>
                )}
                {m.role === "assistant" && Array.isArray(m.meta?.repairs) && m.meta.repairs.length > 0 && (
                  <details className="msg-notes">
                    <summary>Details ({m.meta.repairs.length})</summary>
                    <p className="muted small">Small layout adjustments made automatically so the slides fit cleanly.</p>
                    <ul>{m.meta.repairs.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                  </details>
                )}
              </div>
            ))}
            {busy && <div className="msg assistant"><div className="bubble typing"><i /><i /><i /></div></div>}
          </div>

          {error && (
            <div className={`chat-error ${error.code ?? ""}`}>
              <p>{error.msg}</p>
              {error.code === "ai_not_configured" && (
                <div className="row">
                  <Link className="btn small primary" to="/settings">Open Settings</Link>
                  <button className="small ghost" onClick={() => act(() => api(`/presentations/${id}/sample`, { method: "POST" }), "Sample deck inserted")}>Insert sample deck</button>
                </div>
              )}
            </div>
          )}

          {data.files.length > 0 && (
            <div className="files">{data.files.map((f) => (
              <span key={f.id} className="file-chip" title={`${f.charCount.toLocaleString()} characters; the model reads it in slices on demand`}>📄 {f.name}
                <button className="x" onClick={() => act(async () => { await api(`/presentations/${id}/files/${f.id}`, { method: "DELETE" }); await load(); })}>×</button></span>
            ))}</div>
          )}
          {images.length > 0 && <div className="files">{images.map((src, i) => <span key={i} className="file-chip"><img src={src} alt="" /> image for this message<button className="x" onClick={() => setImages(images.filter((_, j) => j !== i))}>×</button></span>)}</div>}

          {!isHtml && !deleted && <form className="composer" onSubmit={send}>
            <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={slides.length ? `Ask for a change… (editing slide ${slideIdx + 1} by default)` : "Describe the deck you want…"}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} rows={3} />
            <div className="composer-bar">
              <label className="icon-btn" title="Attach a text file as context (.txt, .md, .csv, .json)">＋ File<input type="file" hidden accept=".txt,.md,.csv,.json,.yaml,.yml,text/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) attachFile(f); e.target.value = ""; }} /></label>
              <label className="icon-btn" title="Send a screenshot or reference image with this message (image input)">＋ Image<input type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) attachImage(f); e.target.value = ""; }} /></label>
              <label className="icon-btn" title="Upload a photo to place on a slide">＋ Slide photo<input type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadSlideImage(f); e.target.value = ""; }} /></label>
              <div className="spacer" />
              <button className="primary small" disabled={busy || !text.trim()}>{busy ? "Working…" : "Send"}</button>
            </div>
          </form>}
        </aside>
      </div>
      {share && <ShareDialog p={p} onClose={() => setShare(false)} onSaved={(r) => { setData(r); }} flash={flash} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/** Sharing: status (draft / public / password), the link name (short id is fixed), and the share-card description. */
function ShareDialog({ p, onClose, onSaved, flash }: { p: any; onClose: () => void; onSaved: (r: any) => void; flash: (m: string) => void }) {
  const [status, setStatus] = useState<"draft" | "public" | "password">(p.status === "deleted" ? "draft" : p.status);
  const [password, setPassword] = useState("");
  const [name, setName] = useState(p.slugName);
  const [description, setDescription] = useState(p.description ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const url = `${location.origin}/p/${p.slug}`;
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      let r: any = null;
      if (name !== p.slugName || description !== (p.description ?? "")) r = await api(`/presentations/${p.id}`, { method: "PATCH", body: { slug: name, description } });
      if (status !== p.status || (status === "password" && password)) r = await api(`/presentations/${p.id}/status`, { body: { status, ...(password ? { password } : {}) } });
      if (r) onSaved(r);
      flash(status === "draft" ? "Only you can open it" : "Sharing updated");
      onClose();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const opts = [
    ["draft", "Draft", "Only you. The link shows “not available” to everyone else."],
    ["public", "Public", "Anyone with the link. Not indexed by search engines."],
    ["password", "Password", "Anyone with the link and the password. Share previews show only the title."],
  ] as const;
  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="modal share" onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <h2>Share</h2>
        <fieldset className="choices">
          {opts.map(([v, l, d]) => (
            <label key={v} className={`choice ${status === v ? "on" : ""}`}><input type="radio" name="status" checked={status === v} onChange={() => setStatus(v)} /><span><b>{l}</b><span className="muted small">{d}</span></span></label>
          ))}
        </fieldset>
        {status === "password" && (
          <label>{p.hasPassword ? "New password (leave blank to keep the current one)" : "Password"}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={4} required={!p.hasPassword} autoComplete="new-password" />
            <span className="muted small">Changing it signs out everyone who unlocked the deck before.</span></label>
        )}
        <label>Link
          <div className="slug-edit"><span className="muted">{location.host}/p/</span><input value={name} onChange={(e) => setName(e.target.value)} aria-label="Link name" /><span className="muted">-{p.shortId}</span></div>
          <span className="muted small">The short id never changes. Renaming keeps old links working (they redirect).</span></label>
        <label>Description for share previews
          <textarea rows={2} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Shown on link previews in chat apps (not for password decks)" /></label>
        {status !== "draft" && <div className="row"><code className="link-preview">{url}</code><button type="button" className="ghost small" onClick={() => { navigator.clipboard?.writeText(url); flash("Link copied"); }}>Copy</button></div>}
        {error && <div className="error">{error}</div>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
      </form>
    </div>
  );
}
