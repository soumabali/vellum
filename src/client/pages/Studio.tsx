import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useAuth } from "../App";
import { Dialog, Icon, Mark, StatusPill, useToast } from "../ui";
import type { IconName } from "../ui/icons.gen";
import { usePref } from "../theme/theme";
import { loadDraft, saveDraft, takeFirstPrompt } from "./studioDraft";

type Msg = { id: string; seq: number; role: "user" | "assistant"; content: string; meta: any; pending?: boolean };
type Data = { presentation: any; messages: Msg[]; files: any[]; revisions: { current: number; min: number; max: number } };
type View = "chat" | "split" | "preview";

const SUGGESTIONS = [
  "Create a 10-slide pitch for a boutique coffee roastery in Bali raising $500K: problem, market size, traction (1,200 subscribers, 38% monthly growth), team, use of funds.",
  "Turn my attached notes into a crisp 8-slide update for leadership.",
];
const MIN_CHAT = 320, MIN_PREVIEW = 360;
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function StudioPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState("");
  const [text, setTextState] = useState(() => loadDraft(id!));
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ msg: string; code?: string; retry?: string } | null>(null);
  const [slideIdx, setSlideIdx] = useState(0);
  const [images, setImages] = useState<string[]>([]);
  const [share, setShare] = useState(false);
  const [converting, setConverting] = useState(false);
  const [scope, setScope] = useState<"slide" | "deck">("slide");
  const [view, setView] = usePref<View>("studio-view", "split", ["chat", "split", "preview"]);
  const [chatW, setChatW] = usePref<number>("studio-chat-w", 40);
  const [chatSize] = usePref<number>("chat-size", 16, [14, 16, 18]);
  const [mobile, setMobile] = useState<"chat" | "preview">("chat");
  const [nearBottom, setNearBottom] = useState(true);
  const { flash, node: toastNode } = useToast();
  const { state } = useAuth();
  const readOnly = !!state.impersonation;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const idxRef = useRef(0);
  const firstDone = useRef(false);
  const [drag, setDrag] = useState(false);

  const setText = (v: string | ((t: string) => string)) => setTextState((cur) => { const next = typeof v === "function" ? v(cur) : v; saveDraft(id!, next); return next; });
  const load = async () => { try { setData(await api<Data>(`/presentations/${id}`)); setLoadError(""); } catch (e) { setLoadError((e as Error).message); } };
  useEffect(() => { setData(null); setTextState(loadDraft(id!)); firstDone.current = false; load(); }, [id]);
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      if (e.data && typeof e.data === "object" && e.data.type === "vellum:slide" && Number.isInteger(e.data.index)) { idxRef.current = e.data.index; setSlideIdx(e.data.index); }
    };
    addEventListener("message", onMsg);
    return () => removeEventListener("message", onMsg);
  }, []);
  // Follow new messages only when the reader is already near the bottom; otherwise offer "Jump to latest".
  const scrollToEnd = () => listRef.current?.scrollTo({ top: 1e9, behavior: reducedMotion() ? "auto" : "smooth" });
  useEffect(() => { if (nearBottom) scrollToEnd(); }, [data?.messages.length, busy]);
  const onScroll = () => { const el = listRef.current!; setNearBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 120); };
  // Composer grows from 3 to 8 lines, then scrolls (limits in CSS).
  useLayoutEffect(() => { const t = taRef.current; if (t) { t.style.height = "auto"; t.style.height = `${t.scrollHeight + 2}px`; } }, [text, chatSize]);
  useLayoutEffect(() => { const f = footRef.current; if (f) bodyRef.current?.style.setProperty("--composer-h", `${f.offsetHeight}px`); });

  // Prompt handed over from the dashboard: sent once, never on reload.
  useEffect(() => {
    if (!data || firstDone.current) return;
    firstDone.current = true;
    const fp = takeFirstPrompt(id!);
    if (fp && !data.messages.length && !readOnly && data.presentation.sourceKind !== "html") send(fp);
  }, [data]);

  if (loadError) return <div className="center-screen"><div className="card narrow stack" role="alert"><h2>Couldn't open this presentation</h2><p className="muted">{loadError}</p><div className="row"><Link className="btn" to="/">Back to presentations</Link><button onClick={load}>Retry</button></div></div></div>;
  if (!data) return <div className="center-screen muted" role="status">Loading studio…</div>;
  const p = data.presentation;
  const slides: any[] = p.document.slides;
  const cur = Math.min(slideIdx, Math.max(0, slides.length - 1));
  const activeId = slides[cur]?.id;
  const previewSrc = `/api/presentations/${id}/preview?start=${Math.min(idxRef.current, Math.max(0, slides.length - 1))}&rev=${p.revision}&u=${encodeURIComponent(p.updatedAt)}`;
  const goto = (i: number) => { if (i < 0 || i >= slides.length) return; frameRef.current?.contentWindow?.postMessage({ type: "vellum:goto", index: i }, "*"); };

  const act = async (fn: () => Promise<any>, ok?: string) => {
    setError(null); setSaving(true);
    try { const r = await fn(); if (r?.presentation) setData(r); if (ok) flash(ok); return r; }
    catch (e) { setError({ msg: (e as Error).message }); }
    finally { setSaving(false); }
  };

  async function send(override?: string) {
    const msg = (override ?? text).trim();
    if (!msg || busy || !data) return;
    setBusy(true); setError(null);
    if (override === undefined) setText("");
    setNearBottom(true);
    const optimistic: Msg = { id: "tmp", seq: 1e9, role: "user", content: msg, meta: {}, pending: true };
    setData({ ...data, messages: [...data.messages, optimistic] });
    const sl: any[] = data.presentation.document.slides;
    const focusId = sl[Math.min(idxRef.current, Math.max(0, sl.length - 1))]?.id;
    try {
      const r = await api(`/presentations/${id}/chat`, { body: { text: msg, activeSlideIds: scope === "slide" && focusId ? [focusId] : [], images } });
      setImages([]);
      setData(r);
    } catch (err) {
      const ae = err as ApiError;
      // Keep the last good preview; give the prompt back so nothing typed is lost.
      if (ae.data?.presentation) setData(ae.data); else { setData({ ...data }); setText((t) => t || msg); }
      setError({ msg: ae.message, code: ae.data?.code, retry: msg });
    } finally { setBusy(false); }
  }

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
  const moveToTrash = async () => {
    if (!confirm(`Move "${p.title}" to the Trash? Shared links stop working until you restore and share it again. It is deleted for good after 30 days.`)) return;
    await act(async () => { await api(`/presentations/${id}`, { method: "DELETE" }); await load(); }, "Moved to Trash");
  };
  const canUndo = data.revisions.current > data.revisions.min;
  const canRedo = data.revisions.current < data.revisions.max;
  const fullscreen = () => (isHtml ? document.querySelector<HTMLIFrameElement>(".stage iframe") : frameRef.current)?.requestFullscreen?.();

  // Resizable split: pointer drag or keyboard (arrows / Home / End), clamped, remembered on this device.
  const clampPct = (pct: number) => {
    const w = bodyRef.current?.clientWidth ?? 1200;
    return Math.round(Math.min(Math.max(pct, (MIN_CHAT / w) * 100), 100 - (MIN_PREVIEW / w) * 100) * 10) / 10;
  };
  const onDividerDown = (e: React.PointerEvent) => {
    e.preventDefault(); (e.target as HTMLElement).setPointerCapture(e.pointerId); setDrag(true);
    const rect = bodyRef.current!.getBoundingClientRect();
    const move = (ev: PointerEvent) => bodyRef.current!.style.setProperty("--chat-w", `${clampPct(((ev.clientX - rect.left) / rect.width) * 100)}%`);
    const up = (ev: PointerEvent) => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); setDrag(false); setChatW(clampPct(((ev.clientX - rect.left) / rect.width) * 100)); };
    addEventListener("pointermove", move); addEventListener("pointerup", up);
  };
  const onDividerKey = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 10 : 2;
    const next = e.key === "ArrowLeft" ? chatW - step : e.key === "ArrowRight" ? chatW + step : e.key === "Home" ? 0 : e.key === "End" ? 100 : null;
    if (next === null) return;
    e.preventDefault(); setChatW(clampPct(next));
  };

  const saveState = busy ? { cls: "busy", icon: "refresh-cw" as const, label: "Generating…" } : saving ? { cls: "busy", icon: "refresh-cw" as const, label: "Saving…" }
    : error && !error.code ? { cls: "err", icon: "circle-alert" as const, label: "Last change not saved" } : { cls: "", icon: "circle-check" as const, label: `Revision ${data.revisions.current} saved` };

  return (
    <div className="studio">
      <header className="studio-top">
        <Link to="/" className="btn icon ghost" aria-label="Back to presentations" title="Back to presentations"><Icon name="arrow-left" /></Link>
        <input className="deck-title" aria-label="Presentation title" defaultValue={p.title} key={p.title} readOnly={readOnly} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          onBlur={(e) => e.target.value.trim() && e.target.value !== p.title && act(() => api(`/presentations/${id}`, { method: "PATCH", body: { title: e.target.value.trim() } }), "Renamed")} />
        <StatusPill status={p.status} />
        {isHtml && <span className="badge hide-sm">Uploaded HTML</span>}
        <span className={`save-state hide-sm ${saveState.cls}`} role="status" aria-live="polite"><Icon name={saveState.icon} size={14} />{saveState.label}</span>
        <div className="spacer" />
        <div className="view-switch" role="group" aria-label="Workspace layout">
          <button aria-pressed={view === "chat"} onClick={() => setView("chat")} aria-label="Chat focus" title="Chat focus"><Icon name="message-square" size={18} /></button>
          <button aria-pressed={view === "split"} onClick={() => setView("split")} aria-label="Split chat and preview" title="Split"><Icon name="columns-2" size={18} /></button>
          <button aria-pressed={view === "preview"} onClick={() => setView("preview")} aria-label="Preview focus" title="Preview focus"><Icon name="presentation" size={18} /></button>
        </div>
        <span className="vsep hide-sm" />
        <button className="icon ghost" disabled={!canUndo || readOnly} onClick={() => act(() => api(`/presentations/${id}/undo`, { method: "POST" }), "Undone")} aria-label="Undo last change" title="Undo last change"><Icon name="undo-2" /></button>
        <button className="icon ghost" disabled={!canRedo || readOnly} onClick={() => act(() => api(`/presentations/${id}/redo`, { method: "POST" }), "Redone")} aria-label="Redo" title="Redo"><Icon name="redo-2" /></button>
        <button className="icon ghost hide-sm" disabled={readOnly} onClick={() => act(() => api(`/presentations/${id}/save`, { body: { label: "Saved checkpoint" } }), "Checkpoint saved")} aria-label="Save a checkpoint" title="Save a checkpoint"><Icon name="bookmark-check" /></button>
        {!deleted && <button className="icon ghost hide-sm" disabled={readOnly} onClick={moveToTrash} aria-label="Move to Trash" title="Move to Trash"><Icon name="trash-2" /></button>}
        <a className="btn ghost hide-sm" href={isHtml ? p.contentUrl : `/api/presentations/${id}/preview`} target="_blank" rel="noreferrer"><Icon name="play" size={16} />Present</a>
        {p.status !== "draft" && !deleted && <button className="icon ghost hide-sm" onClick={() => { navigator.clipboard?.writeText(publicUrl); flash("Link copied"); }} aria-label="Copy share link" title="Copy share link"><Icon name="copy" /></button>}
        {(p.status === "public" || p.status === "password") && !isHtml && p.publishedRevision !== p.revision && <button className="small hide-sm" disabled={readOnly} onClick={() => act(() => api(`/presentations/${id}/publish`, { method: "POST" }), "Shared link updated")}>Update link</button>}
        <MoreMenu items={[
          { label: "Present", icon: "play", href: isHtml ? p.contentUrl : `/api/presentations/${id}/preview` },
          { label: "Save a checkpoint", icon: "bookmark-check", disabled: readOnly, onClick: () => act(() => api(`/presentations/${id}/save`, { body: { label: "Saved checkpoint" } }), "Checkpoint saved") },
          ...(p.status !== "draft" && !deleted ? [{ label: "Copy share link", icon: "copy" as const, onClick: () => { navigator.clipboard?.writeText(publicUrl); flash("Link copied"); } }] : []),
          ...((p.status === "public" || p.status === "password") && !isHtml && p.publishedRevision !== p.revision ? [{ label: "Update shared link", icon: "refresh-cw" as const, disabled: readOnly, onClick: () => act(() => api(`/presentations/${id}/publish`, { method: "POST" }), "Shared link updated") }] : []),
          ...(!deleted ? [{ label: "Move to Trash", icon: "trash-2" as const, disabled: readOnly, onClick: moveToTrash }] : []),
        ]} />
        <button className="primary" disabled={deleted || readOnly} onClick={() => setShare(true)} aria-label="Share"><Icon name="share-2" size={16} /><span className="hide-xs">Share</span></button>
      </header>

      {deleted && <div className="notice bar" role="status">This presentation is in the Trash. <button className="small" disabled={readOnly} onClick={() => act(() => api(`/presentations/${id}/restore`, { method: "POST" }), "Restored")}><Icon name="rotate-ccw" size={16} />Restore</button></div>}
      <nav className="mobile-tabs" role="tablist" aria-label="Studio panel">
        <button role="tab" aria-selected={mobile === "chat"} className={mobile === "chat" ? "ghost on" : "ghost"} onClick={() => setMobile("chat")}><Icon name="message-square" size={16} />Chat</button>
        <button role="tab" aria-selected={mobile === "preview"} className={mobile === "preview" ? "ghost on" : "ghost"} onClick={() => setMobile("preview")}><Icon name="presentation" size={16} />Preview</button>
      </nav>
      <div className="studio-body" ref={bodyRef} data-view={view} data-mobile={mobile} style={{ ["--chat-w" as string]: `${chatW}%`, ["--chat-size" as string]: `${chatSize}px`, ["--chat-line" as string]: `${Math.round(chatSize * 1.625)}px` }}>
        <section className="chat" aria-label="AI conversation">
          <div className="chat-list" ref={listRef} onScroll={onScroll}>
            <div className="chat-inner" aria-live="polite" aria-relevant="additions">
              {isHtml && (
                <div className="chat-empty">
                  <h3>Uploaded HTML deck</h3>
                  <p>It's shared exactly as uploaded, with the same draft / public / password links. To edit it with chat, convert it: your AI provider rebuilds every slide as native Vellum slides using this deck's imported design system. The original upload is kept.</p>
                  <div><button className="primary" disabled={converting || readOnly} onClick={convert}>{converting ? "Converting…" : "Convert to Vellum format"}</button></div>
                </div>
              )}
              {!isHtml && data.messages.length === 0 && !busy && (
                <div className="chat-empty">
                  <h3>Describe your presentation</h3>
                  <p>Who is it for, what should they walk away with, and the facts or numbers to include. Attach notes as text files. Vellum returns structured changes; the renderer does the design.</p>
                  {SUGGESTIONS.map((s) => <button key={s} className="suggestion" disabled={readOnly} onClick={() => { setText(s); taRef.current?.focus(); }}>{s}</button>)}
                </div>
              )}
              {data.messages.map((m) => (
                <article key={m.id + m.seq} className={`msg ${m.role}${m.pending ? " pending" : ""}${m.meta?.error ? " err" : ""}`} aria-label={m.role === "user" ? "You" : "Vellum"}>
                  {m.role === "assistant" && <span className="who-ai"><Mark size={16} />Vellum</span>}
                  <div className="bubble">{m.content}</div>
                  {m.pending && <span className="msg-meta">Sending…</span>}
                  {m.role === "assistant" && (m.meta?.revision || m.meta?.usage) && (
                    <div className="msg-meta">
                      {m.meta.revision ? <span><Icon name="circle-check" size={14} />Saved as revision {m.meta.revision} · {m.meta.ops} change{m.meta.ops === 1 ? "" : "s"}</span> : <span>No changes made</span>}
                      {m.meta.usage?.inputTokens ? <span title="input / cached / output tokens">{m.meta.usage.inputTokens.toLocaleString()} in{m.meta.usage.cachedTokens ? ` (${m.meta.usage.cachedTokens.toLocaleString()} cached)` : ""} · {m.meta.usage.outputTokens.toLocaleString()} out</span> : null}
                    </div>
                  )}
                  {m.role === "assistant" && Array.isArray(m.meta?.repairs) && m.meta.repairs.length > 0 && (
                    <details className="msg-notes">
                      <summary>Details ({m.meta.repairs.length})</summary>
                      <p>Small layout adjustments made automatically so the slides fit cleanly.</p>
                      <ul>{m.meta.repairs.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                    </details>
                  )}
                </article>
              ))}
              {busy && <div className="msg assistant"><span className="who-ai"><Mark size={16} />Vellum</span><div className="generating" role="status"><span className="bar" aria-hidden="true" />Generating… the current preview stays until the new revision is ready.</div></div>}
            </div>
          </div>
          {!nearBottom && <button className="small jump" onClick={() => { setNearBottom(true); scrollToEnd(); }}><Icon name="arrow-down" size={16} />Jump to latest</button>}

          <div className="chat-foot" ref={footRef}><div className="chat-foot-inner">
            {error && (
              <div className={`chat-error ${error.code ?? ""}`} role="alert">
                <p>{error.msg}</p>
                {error.code === "ai_not_configured" ? (
                  <div className="row">
                    <Link className="btn small primary" to="/settings">Open Settings</Link>
                    <button className="small ghost" disabled={readOnly} onClick={() => act(() => api(`/presentations/${id}/sample`, { method: "POST" }), "Sample deck inserted")}>Insert sample deck</button>
                  </div>
                ) : error.retry ? (
                  <div className="row"><button className="small" disabled={busy || readOnly} onClick={() => { const r = error.retry!; if (text.trim() === r) setText(""); send(r); }}><Icon name="refresh-cw" size={16} />Retry generation</button>
                    <button className="small ghost" onClick={() => setError(null)}>Dismiss</button></div>
                ) : <div className="row"><button className="small ghost" onClick={() => setError(null)}>Dismiss</button></div>}
              </div>
            )}
            {data.files.length > 0 && (
              <div className="files">{data.files.map((f) => (
                <span key={f.id} className="file-chip" title={`${f.charCount.toLocaleString()} characters; the model reads it in slices on demand`}><Icon name="file-text" size={14} />{f.name}
                  <button className="x" disabled={readOnly} aria-label={`Remove ${f.name}`} onClick={() => act(async () => { await api(`/presentations/${id}/files/${f.id}`, { method: "DELETE" }); await load(); })}><Icon name="x" size={14} /></button></span>
              ))}</div>
            )}
            {images.length > 0 && <div className="files">{images.map((src, i) => <span key={i} className="file-chip"><img src={src} alt="" /> Image for this message<button className="x" aria-label="Remove image" onClick={() => setImages(images.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button></span>)}</div>}

            {!isHtml && !deleted && <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }} aria-busy={busy}>
              <textarea ref={taRef} value={text} onChange={(e) => setText(e.target.value)} rows={3} disabled={readOnly} aria-label="Message to Vellum"
                placeholder={readOnly ? "Read-only while viewing as this user" : slides.length ? "Ask for a change…" : "Describe the deck you want…"}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); send(); } }} />
              <div className="composer-bar">
                <label className="icon-btn" title="Attach a text file as context (.txt, .md, .csv, .json)"><Icon name="file-text" size={16} />File<input type="file" disabled={readOnly} accept=".txt,.md,.csv,.json,.yaml,.yml,text/*" onChange={(e) => { const f = e.target.files?.[0]; if (f) attachFile(f); e.target.value = ""; }} /></label>
                <label className="icon-btn" title="Send a screenshot or reference image with this message (image input)"><Icon name="image" size={16} />Image<input type="file" disabled={readOnly} accept="image/png,image/jpeg,image/webp" onChange={(e) => { const f = e.target.files?.[0]; if (f) attachImage(f); e.target.value = ""; }} /></label>
                <label className="icon-btn" title="Upload a photo to place on a slide"><Icon name="image-plus" size={16} />Slide photo<input type="file" disabled={readOnly} accept="image/png,image/jpeg,image/webp,image/gif" onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadSlideImage(f); e.target.value = ""; }} /></label>
                <div className="spacer" />
                {slides.length > 0 && (
                  <select value={scope} onChange={(e) => setScope(e.target.value as "slide" | "deck")} aria-label="What the message edits">
                    <option value="slide">Slide {cur + 1} only</option><option value="deck">Entire deck</option>
                  </select>
                )}
                <button className="primary send" disabled={busy || !text.trim() || readOnly} aria-label={busy ? "Generating" : "Send message"} title="Send (Enter). New line: Shift+Enter"><Icon name="arrow-up" /></button>
              </div>
            </form>}
          </div></div>
        </section>

        <button className={`divider${drag ? " drag" : ""}`} role="separator" aria-orientation="vertical" aria-label="Resize chat and preview" aria-valuemin={0} aria-valuemax={100} aria-valuenow={chatW}
          onPointerDown={onDividerDown} onKeyDown={onDividerKey} onDoubleClick={() => setChatW(40)} title="Drag or use arrow keys to resize. Double-click to reset." />

        <section className="stage" aria-label="Presentation preview">
          <div className="stage-bar">
            {!isHtml && slides.length > 0 ? (
              <div className="slide-nav">
                <button className="icon sm" onClick={() => goto(cur - 1)} disabled={cur === 0} aria-label="Previous slide"><Icon name="chevron-left" /></button>
                <span className="count" aria-live="polite">{cur + 1} / {slides.length}</span>
                <button className="icon sm" onClick={() => goto(cur + 1)} disabled={cur >= slides.length - 1} aria-label="Next slide"><Icon name="chevron-right" /></button>
              </div>
            ) : <span className="muted small">{isHtml ? "Original upload · isolated content origin" : "No slides yet"}</span>}
            <div className="spacer" />
            <button className="icon sm ghost" onClick={fullscreen} aria-label="Full screen preview" title="Full screen"><Icon name="maximize" size={18} /></button>
          </div>
          <div className="stage-main">
            {isHtml ? (
              <>
                {/* Uploaded HTML only ever runs on the separate content origin, inside a sandbox without allow-same-origin. */}
                <iframe title="Uploaded HTML (sandboxed, separate origin)" className="preview-frame" src={p.contentUrl ?? "about:blank"} sandbox="allow-scripts allow-popups" referrerPolicy="no-referrer" allowFullScreen />
                <p className="stage-hint">Original upload, shown as-is from the isolated content origin. Convert it to edit slides with chat.</p>
              </>
            ) : (
              <>
                {/* The deck renders with its own design system inside a sandboxed iframe; app theme tokens never reach it. */}
                <iframe ref={frameRef} key={previewSrc} title="Slide preview" className="preview-frame" src={previewSrc} sandbox="allow-scripts allow-popups" allowFullScreen />
                {slides.length > 0 && (
                  <div className="thumbs" role="list" aria-label="Slides">
                    {slides.map((s, i) => (
                      <button key={s.id} role="listitem" className="thumb" aria-current={i === cur} onClick={() => goto(i)} aria-label={`Slide ${i + 1}: ${slideTitle(s)}`}>
                        <span className="n">{String(i + 1).padStart(2, "0")}</span><span className="t">{slideTitle(s)}</span><span className="l">{String(s.layout).replace(/_/g, " ")}</span>
                      </button>
                    ))}
                  </div>
                )}
                <p className="stage-hint">Revision {p.revision}. Click inside the preview and use ← → to move between slides. Messages edit {scope === "slide" ? "the slide you're viewing" : "the whole deck"}.</p>
              </>
            )}
          </div>
        </section>
      </div>
      {share && <ShareDialog p={p} onClose={() => setShare(false)} onSaved={(r) => { setData(r); }} flash={flash} />}
      {toastNode}
    </div>
  );
}

/** Phone-only overflow menu so no studio action is lost when the topbar is narrow. Escape closes and returns focus. */
function MoreMenu({ items }: { items: { label: string; icon: IconName; onClick?: () => void; href?: string; disabled?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); btn.current?.focus(); } };
    const onDown = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener("keydown", onKey); addEventListener("mousedown", onDown);
    box.current?.querySelector<HTMLElement>(".menu a, .menu button")?.focus();
    return () => { removeEventListener("keydown", onKey); removeEventListener("mousedown", onDown); };
  }, [open]);
  return (
    <div className="profile show-sm" ref={box}>
      <button ref={btn} className="icon ghost" aria-haspopup="menu" aria-expanded={open} aria-label="More actions" onClick={() => setOpen(!open)}><Icon name="ellipsis" /></button>
      {open && <div className="menu" role="menu">{items.map((it) => it.href
        ? <a key={it.label} role="menuitem" href={it.href} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}><Icon name={it.icon} size={16} />{it.label}</a>
        : <button key={it.label} role="menuitem" disabled={it.disabled} onClick={() => { setOpen(false); it.onClick?.(); }}><Icon name={it.icon} size={16} />{it.label}</button>)}</div>}
    </div>
  );
}

const slideTitle = (s: any): string => String(s.title ?? s.blocks?.find((b: { text?: string }) => b.text)?.text ?? s.quote?.text ?? s.layout).replace(/\*/g, "");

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
    <Dialog title="Share" onClose={onClose} onSubmit={save}>
        <fieldset className="choices"><legend>Who can open it</legend>
          {opts.map(([v, l, d]) => (
            <label key={v} className={`choice ${status === v ? "on" : ""}`}><input type="radio" name="status" checked={status === v} onChange={() => setStatus(v)} /><span><b>{l}</b><span className="muted small">{d}</span></span></label>
          ))}
        </fieldset>
        {status === "password" && (
          <label>{p.hasPassword ? "New password (leave blank to keep the current one)" : "Password"}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={4} required={!p.hasPassword} autoComplete="new-password" />
            <span className="muted small">Changing it signs out everyone who unlocked the deck before.</span></label>
        )}
        <label>Link name
          <div className="slug-edit"><span className="muted small">/p/</span><input value={name} onChange={(e) => setName(e.target.value)} aria-label="Link name" /><span className="muted">-{p.shortId}</span></div>
          <span className="muted small">The short id never changes. Renaming keeps old links working (they redirect).</span></label>
        <label>Description for share previews
          <textarea rows={2} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Shown on link previews in chat apps (not for password decks)" /></label>
        {status !== "draft" && <div className="row"><code className="link-preview">{url}</code><button type="button" className="ghost small" onClick={() => { navigator.clipboard?.writeText(url); flash("Link copied"); }}>Copy</button></div>}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row end"><button type="button" className="ghost" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
    </Dialog>
  );
}
