import { useState } from "react";
import { api } from "../api";
import { useAuth } from "../App";

export function AuthPage() {
  const { state, refresh } = useAuth();
  const setup = state.needsSetup;
  const [mode, setMode] = useState<"login" | "register">(setup ? "register" : "login");
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try { await api(`/auth/${mode}`, { body: mode === "login" ? { email: form.email, password: form.password } : form }); await refresh(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <div className="auth">
      <div className="auth-art">
        <div className="brand big"><span className="logo-mark">V</span> Vellum</div>
        <h1>Presentations you <em>describe</em>,<br />designed by your own systems.</h1>
        <p>Chat your content in. Vellum lays it out with your colors, type and motion, and gives you a private link when it's ready.</p>
      </div>
      <form className="auth-card" onSubmit={submit}>
        <h2>{setup ? "Create the owner account" : mode === "login" ? "Sign in" : "Create account"}</h2>
        {setup && <p className="muted small">This first account becomes the admin.</p>}
        {mode === "register" && !setup && <p className="muted small">Free account, active right away. You'll add your own AI provider token in Settings.</p>}
        {mode === "register" && <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus /></label>}
        <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoFocus={mode === "login"} /></label>
        <label>Password<input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={mode === "register" ? 10 : 1} placeholder={mode === "register" ? "At least 10 characters" : ""} /></label>
        {error && <div className="error">{error}</div>}
        <button className="primary" disabled={busy}>{busy ? "Please wait…" : setup ? "Create account" : mode === "login" ? "Sign in" : "Create account"}</button>
        {!setup && state.registrationOpen && <button type="button" className="link" onClick={() => setMode(mode === "login" ? "register" : "login")}>{mode === "login" ? "Create an account" : "I have an account"}</button>}
      </form>
    </div>
  );
}
