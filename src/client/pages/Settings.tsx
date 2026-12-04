import { useEffect, useState } from "react";
import { api } from "../api";

export function SettingsPage() {
  const [s, setS] = useState<any>(null);
  const [form, setForm] = useState({ model: "", baseUrl: "https://api.openai.com/v1", token: "", apiMode: "chat_completions", capabilities: {} as any });
  const [status, setStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/settings/ai").then((r) => {
      setS(r.settings);
      if (r.settings) setForm({ model: r.settings.model, baseUrl: r.settings.baseUrl, token: "", apiMode: r.settings.apiMode, capabilities: r.settings.capabilities ?? {} });
    });
  }, []);
  const cap = (k: string, v: unknown) => setForm({ ...form, capabilities: { ...form.capabilities, [k]: v } });
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setStatus(null);
    try {
      const r = await api("/settings/ai", { method: "PUT", body: { ...form, token: form.token || undefined } });
      setS(r.settings); setForm({ ...form, token: "" });
      setStatus({ ok: true, msg: `Connection works. Saved${r.test?.sample ? ` (model replied "${r.test.sample}")` : ""}.` });
    } catch (err) { setStatus({ ok: false, msg: (err as Error).message }); }
    finally { setBusy(false); }
  };
  return (
    <div className="page narrow-page">
      <header className="page-head"><div><h1>Settings</h1><p className="muted">AI provider for the studio chat. Any OpenAI-compatible API works.</p></div></header>
      <form className="card form" onSubmit={save}>
        <h3>AI provider</h3>
        <label>Model name<input value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} placeholder="gpt-6-luna" required /></label>
        <label>Base URL<input value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" required /></label>
        <label>API token
          <input type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} placeholder={s?.hasToken ? `Saved token ••••${s.tokenLast4} (leave empty to keep)` : "sk-…"} required={!s?.hasToken} />
          <span className="muted small">Encrypted at rest. It is never sent back to the browser, logged, or included in published decks.</span>
        </label>
        <details>
          <summary>Advanced: API mode & capabilities</summary>
          <label>API mode<select value={form.apiMode} onChange={(e) => setForm({ ...form, apiMode: e.target.value })}>
            <option value="chat_completions">Chat Completions (/v1/chat/completions), most compatible</option>
            <option value="responses">Responses (/v1/responses), tools with reasoning</option>
          </select></label>
          <label>Reasoning effort<select value={form.capabilities.reasoningEffort ?? ""} onChange={(e) => cap("reasoningEffort", e.target.value || null)}>
            <option value="">Don't send</option><option value="none">none</option><option value="low">low</option><option value="medium">medium</option><option value="high">high</option>
          </select><span className="muted small">gpt-6-luna: function calling on Chat Completions requires "none". Use Responses mode for tools with reasoning.</span></label>
          <div className="two">
            <label className="check"><input type="checkbox" checked={form.capabilities.structuredOutputs ?? true} onChange={(e) => cap("structuredOutputs", e.target.checked)} />Structured outputs (JSON schema)</label>
            <label className="check"><input type="checkbox" checked={form.capabilities.tools ?? true} onChange={(e) => cap("tools", e.target.checked)} />Function calling (file/slide/icon tools)</label>
            <label className="check"><input type="checkbox" checked={form.capabilities.vision ?? true} onChange={(e) => cap("vision", e.target.checked)} />Image input</label>
            <label className="check"><input type="checkbox" checked={form.capabilities.promptCacheKey ?? false} onChange={(e) => cap("promptCacheKey", e.target.checked)} />Send prompt_cache_key</label>
          </div>
          <label>Soft input limit (tokens per request)<input type="number" min={8000} max={1000000} value={form.capabilities.softInputLimit ?? 200000} onChange={(e) => cap("softInputLimit", Number(e.target.value))} />
            <span className="muted small">Context is trimmed to stay under this. gpt-6-luna bills prompts over 272K input tokens at 2x.</span></label>
        </details>
        {status && <div className={status.ok ? "success" : "error"}>{status.msg}</div>}
        <div className="row end"><button className="primary" disabled={busy}>{busy ? "Testing connection…" : "Save & test"}</button></div>
        {s?.lastTestedAt && <p className="muted small">Last tested {new Date(s.lastTestedAt).toLocaleString()} · {s.lastTestOk ? "OK" : "failed"}</p>}
      </form>
    </div>
  );
}
