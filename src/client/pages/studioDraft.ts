/** Per-deck chat drafts (localStorage) and the one-shot first prompt handed over from the dashboard (sessionStorage). */
const DRAFT = (id: string) => `vellum-draft:${id}`;
const FIRST = (id: string) => `vellum-first-prompt:${id}`;
export function loadDraft(id: string): string { try { return localStorage.getItem(DRAFT(id)) ?? ""; } catch { return ""; } }
export function saveDraft(id: string, text: string) { try { if (text) localStorage.setItem(DRAFT(id), text); else localStorage.removeItem(DRAFT(id)); } catch { /* ignore */ } }
export function queueFirstPrompt(id: string, text: string) { try { sessionStorage.setItem(FIRST(id), text); } catch { /* ignore */ } }
/** Returns the queued prompt once and removes it, so reloads never resend. */
export function takeFirstPrompt(id: string): string | null {
  try { const v = sessionStorage.getItem(FIRST(id)); if (v != null) sessionStorage.removeItem(FIRST(id)); return v; } catch { return null; }
}
