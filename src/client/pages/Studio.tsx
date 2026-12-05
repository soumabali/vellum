import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, ApiError } from "../api";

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
  const canUndo = data.revisions.current > data.revisions.min;
  const canRedo = data.revisions.current < data.revisions.max;

  return (
    <div className="studio">
      <header className="studio-top">
        <Link to="/" className="ghost small">← Decks</Link>
        <input className="deck-title" defaultValue={p.title} key={p.title} onBlur={(e) => e.target.value.trim() && e.target.value !== p.title && act(() => api(`/presentations/${id}`, { method: "PATCH", body: { title: e.target.value.trim() } }), "Renamed")} />
        <span className={`status ${p.status}`}>{p.status === "public" ? "Public" : "Draft"}</span>
        <div className="spacer" />
        <span className="muted small rev">rev {data.revisions.current}</span>
        <button className="ghost small" disabled={!canUndo} onClick={() => act(() => api(`/presentations/${id}/undo`, { method: "POST" }), "Undone")} title="Undo last change">↶ Undo</button>
        <button className="ghost small" disabled={!canRedo} onClick={() => act(() => api(`/presentations/${id}/redo`, { method: "POST" }), "Redone")} title="Redo">↷ Redo</button>
        <button className="ghost small" onClick={() => act(() => api(`/presentations/${id}/save`, { body: { label: "Saved checkpoint" } }), "Checkpoint saved")}>Save</button>
        <a className="ghost small btn" href={`/api/presentations/${id}/preview`} target="_blank" rel="noreferrer">Present</a>
        {p.status === "public" ? (
          <>
            <button className="ghost small" onClick={() => { navigator.clipboard?.writeText(publicUrl); flash("Link copied"); }}>Copy link</button>
            <a className="ghost small btn" href={`/p/${p.slug}`} target="_blank" rel="noreferrer">Open public</a>
            <button className="small" onClick={() => act(() => api(`/presentations/${id}/publish`, { method: "POST" }), "Public link updated")} disabled={p.publishedRevision === p.revision}>{p.publishedRevision === p.revision ? "Up to date" : "Update link"}</button>
            <button className="ghost small danger" onClick={() => act(() => api(`/presentations/${id}/unpublish`, { method: "POST" }), "Back to draft")}>Unpublish</button>
          </>
        ) : (
          <button className="primary small" disabled={!slides.length} onClick={() => act(() => api(`/presentations/${id}/publish`, { method: "POST" }), "Published")}>Publish</button>
        )}
      </header>

      <div className="studio-body">
        <aside className="outline">
          <div className="outline-head muted small">{slides.length} slides</div>
          {slides.map((s, i) => (
            <button key={s.id} className={`ol-item ${i === slideIdx ? "on" : ""}`} onClick={() => goto(i)}>
              <span className="ol-n">{i + 1}</span>
              <span className="ol-t">{(s.title ?? s.blocks?.find((b: { text?: string }) => b.text)?.text ?? s.quote?.text ?? s.layout).replace(/\*/g, "")}</span>
              <span className="ol-l">{s.layout.replace("_", " ")}</span>
            </button>
          ))}
          {!slides.length && <p className="muted small pad">Slides appear here once the chat drafts them.</p>}
        </aside>

        <section className="stage-wrap">
          <iframe ref={frameRef} key={previewSrc} title="Slide preview" className="preview-frame" src={previewSrc} sandbox="allow-scripts allow-popups" />
          <div className="stage-hint muted small">Preview of revision {p.revision}. ← → or click the outline to move between slides. The chat edits the slide you're viewing by default.</div>
        </section>

        <aside className="chat">
          <div className="chat-list" ref={listRef}>
            {data.messages.length === 0 && (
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

          <form className="composer" onSubmit={send}>
            <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={slides.length ? `Ask for a change… (editing slide ${slideIdx + 1} by default)` : "Describe the deck you want…"}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} rows={3} />
            <div className="composer-bar">
              <label className="icon-btn" title="Attach a text file as context (.txt, .md, .csv, .json)">＋ File<input type="file" hidden accept=".txt,.md,.csv,.json,.yaml,.yml,text/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) attachFile(f); e.target.value = ""; }} /></label>
              <label className="icon-btn" title="Send a screenshot or reference image with this message (image input)">＋ Image<input type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) attachImage(f); e.target.value = ""; }} /></label>
              <label className="icon-btn" title="Upload a photo to place on a slide">＋ Slide photo<input type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadSlideImage(f); e.target.value = ""; }} /></label>
              <div className="spacer" />
              <button className="primary small" disabled={busy || !text.trim()}>{busy ? "Working…" : "Send"}</button>
            </div>
          </form>
        </aside>
      </div>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
