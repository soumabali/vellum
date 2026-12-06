import { useId, useState } from "react";
import { api } from "../api";
import { useAuth } from "../App";
import { Icon, Logo, ThemeControl } from "../ui";

export function AuthPage() {
  const { state, refresh } = useAuth();
  const setup = state.needsSetup;
  const [mode, setMode] = useState<"login" | "register">(setup ? "register" : "login");
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const id = useId();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try { await api(`/auth/${mode}`, { body: mode === "login" ? { email: form.email, password: form.password } : form }); await refresh(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  const title = setup ? "Create the owner account" : mode === "login" ? "Sign in" : "Create account";
  const connecting = location.pathname === "/oauth/authorize";
  const err = error ? `${id}-err` : undefined;
  return (
    <div className="auth">
      <section className="auth-art" aria-label="About Vellum">
        <img className="hero" src="/brand/hero.svg" alt="" />
        <Logo height={28} tone="dark" />
        <div className="lede">
          <span className="kicker">The AI presentation studio</span>
          <h1>Think freely.<br /><strong>Present brilliantly.</strong></h1>
          <p>Describe what you need in a conversation. Vellum lays it out with your own design system and gives you a private link when it's ready.</p>
        </div>
        <span className="foot">Your decks stay private until you share them.</span>
      </section>
      <main className="auth-side">
        <ThemeControl />
        <form className="auth-card" onSubmit={submit} aria-busy={busy} noValidate={false}>
          <div><h2>{title}</h2>
            {connecting && <p className="notice" role="note">Sign in to connect an app (like ChatGPT) to your Vellum design systems. You'll confirm access on the next screen.</p>}
            <p className="muted">{setup ? "This first account becomes the admin." : mode === "register" ? "Free account, active right away. You'll add your own AI provider token in Settings." : "Welcome back to your workspace."}</p></div>
          {mode === "register" && <label>Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required autoFocus autoComplete="name" aria-describedby={err} /></label>}
          <label>Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoFocus={mode === "login"} autoComplete="email" aria-describedby={err} aria-invalid={!!error || undefined} /></label>
          <label htmlFor={`${id}-pw`}>Password</label>
          <div className="pw-wrap" style={{ marginTop: -10 }}>
            <input id={`${id}-pw`} type={show ? "text" : "password"} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required minLength={mode === "register" ? 10 : 1}
              autoComplete={mode === "login" ? "current-password" : "new-password"} aria-describedby={[mode === "register" ? `${id}-pwh` : "", err ?? ""].join(" ").trim() || undefined} aria-invalid={!!error || undefined} />
            <button type="button" className="ghost" onClick={() => setShow(!show)} aria-label={show ? "Hide password" : "Show password"} aria-pressed={show}><Icon name={show ? "eye-off" : "eye"} /></button>
          </div>
          {mode === "register" && <span id={`${id}-pwh`} className="muted small" style={{ marginTop: -10 }}>At least 10 characters.</span>}
          {error && <div className="error" id={err} role="alert">{error}</div>}
          <button className="primary" disabled={busy}>{busy ? "Please wait…" : setup ? "Create account" : mode === "login" ? "Sign in" : "Create account"}</button>
          {!setup && state.registrationOpen && (
            <p className="auth-switch">{mode === "login" ? "New to Vellum? " : "Already have an account? "}
              <button type="button" className="link" onClick={() => { setMode(mode === "login" ? "register" : "login"); setError(""); }}>{mode === "login" ? "Create an account" : "Sign in"}</button></p>
          )}
        </form>
      </main>
    </div>
  );
}
