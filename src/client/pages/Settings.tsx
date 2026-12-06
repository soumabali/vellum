import { useEffect, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../App";
import { Icon, ThemeControl, useConfirm } from "../ui";
import type { IconName } from "../ui/icons.gen";
import { usePref } from "../theme/theme";
import { ConnectedApps } from "./ConnectedApps";

const SECTIONS: { to: string; label: string; icon: IconName; hint: string }[] = [
  { to: "/settings/general", label: "General", icon: "user", hint: "Appearance, account and chat text size" },
  { to: "/settings/ai", label: "AI provider", icon: "sparkles", hint: "Model, base URL and API token" },
  { to: "/settings/mcp", label: "MCP", icon: "plug", hint: "Connected apps and personal access tokens" },
];

/** /settings redirects to General; /settings#mcp keeps the old Connected apps deep link. */
function SettingsRedirect() {
  const loc = useLocation();
  if (loc.hash === "#mcp") return <Navigate to="/settings/mcp" replace />;
  return <Navigate to="/settings/general" replace />;
}

export function SettingsPage() {
  return (
    <div className="page settings-page">
      <header className="page-head"><div><h1>Settings</h1><p className="muted">Appearance, the AI provider for the studio chat, connected apps and your account.</p></div></header>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <NavLink key={s.to} to={s.to}>
              <Icon name={s.icon} size={18} />
              <span className="nav-text"><span className="label">{s.label}</span><span className="hint muted small">{s.hint}</span></span>
            </NavLink>
          ))}
        </nav>
        <div className="settings-body">
          <Routes>
            <Route index element={<SettingsRedirect />} />
            <Route path="general" element={<GeneralSettings />} />
            <Route path="ai" element={<AiSettings />} />
            <Route path="mcp" element={<ConnectedApps />} />
            <Route path="*" element={<Navigate to="/settings/general" replace />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

function GeneralSettings() {
  const { state, refresh } = useAuth();
  return (
    <>
      <Appearance />
      <Account />
      {state.user?.role !== "admin" && <DeleteAccount onDone={refresh} />}
    </>
  );
}

function Account() {
  const { state } = useAuth();
  const u = state.user!;
  return (
    <section className="card form" aria-labelledby="acct-h">
      <div><h3 id="acct-h">Account</h3><p className="muted small">Your name and email were set when you created the account.</p></div>
      <div className="setting">
        <div><b>{u.name}</b><span className="muted small">{u.email}</span></div>
        {u.role === "admin" && <em className="pill accent">Admin</em>}
      </div>
    </section>
  );
}

function AiSettings() {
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
    <form className="card form" onSubmit={save} aria-labelledby="ai-h">
      <div><h3 id="ai-h">AI provider</h3><p className="muted small">Any OpenAI-compatible API works.</p></div>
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
      {status && <div className={status.ok ? "success" : "error"} role={status.ok ? "status" : "alert"}>{status.msg}</div>}
      <div className="row end"><button className="primary" disabled={busy}>{busy ? "Testing connection…" : "Save & test"}</button></div>
      {s?.lastTestedAt && <p className="muted small">Last tested {new Date(s.lastTestedAt).toLocaleString()} · {s.lastTestOk ? "OK" : "failed"}</p>}
    </form>
  );
}

function DeleteAccount({ onDone }: { onDone: () => Promise<void> }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const { ask, node: confirmNode } = useConfirm();
  const del = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!(await ask({ title: "Delete your account?", body: "Your account, presentations, design systems and stored AI token are deleted permanently.", confirmLabel: "Delete account", danger: true }))) return;
    try { await api("/auth/delete-account", { body: { password: pw } }); await onDone(); } catch (x) { setErr((x as Error).message); }
  };
  return (
    <form className="card stack danger-zone" onSubmit={del}>
      <h3>Delete account</h3>
      <p className="muted small">Removes your account, presentations, design systems and stored AI token. Public links stop working.</p>
      <label>Confirm with your password<input type="password" value={pw} onChange={(e) => setPw(e.target.value)} required autoComplete="current-password" /></label>
      {err && <div className="error" role="alert">{err}</div>}
      <div className="row end"><button className="ghost danger" disabled={!pw}>Delete my account</button></div>
      {confirmNode}
    </form>
  );
}

/** Device-local reading preferences. Saved in this browser only (no server storage). */
function Appearance() {
  const [size, setSize] = usePref<number>("chat-size", 16, [14, 16, 18]);
  return (
    <section className="card form" aria-labelledby="ap-h">
      <div><h3 id="ap-h">Appearance</h3><p className="muted small">Theme is saved to your account (and remembered in this browser); text size stays in this browser. Presentations always keep their own design system colors.</p></div>
      <div className="setting"><div><b>Theme</b><span className="muted small">System follows your device's light or dark setting.</span></div><ThemeControl variant="radios" /></div>
      <div className="setting"><div><b>Chat text size</b><span className="muted small">For long sessions in the studio.</span></div>
        <fieldset className="segmented" role="radiogroup" aria-label="Chat text size">
          {([14, 16, 18] as const).map((n) => <label key={n} className={size === n ? "on" : ""}><input type="radio" name="chat-size" checked={size === n} onChange={() => setSize(n)} />{n === 14 ? "Small" : n === 16 ? "Default" : "Large"}</label>)}
        </fieldset></div>
    </section>
  );
}
