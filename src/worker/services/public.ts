/**
 * Public deck URLs: /p/{name}-{shortid}. Status decides who sees what:
 *   draft    -> owner only (live render), everyone else 404
 *   public   -> static snapshot (Vellum) or sandboxed content-origin iframe (uploaded HTML)
 *   password -> server-rendered unlock form; a signed per-deck cookie (bound to password_version)
 *   deleted  -> 404 (Trash)
 * Old slugs (renames) and bare short ids 301 to the canonical URL.
 */
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { eq } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { verifyPassword } from "../lib/crypto";
import { clientIp, deriveKey, hmac, rateLimit, safeEqual, signedContentUrl } from "../lib/security";
import { loadUser } from "../middleware/auth";
import { renderPresentation } from "./render";
import { migrateDocument } from "../../shared/document";

type Pres = typeof schema.presentations.$inferSelect;
const NOINDEX = "noindex, nofollow, noarchive, nosnippet, noimageindex";
const UNLOCK_HOURS = 12;

export const escHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const plain = (s: string) => s.replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim();

export async function resolveSlug(c: Context<AppEnv>, slug: string): Promise<{ p: Pres | null; redirect: boolean }> {
  const db = c.var.db;
  const [direct] = await db.select().from(schema.presentations).where(eq(schema.presentations.slug, slug)).limit(1);
  if (direct) return { p: direct, redirect: false };
  const [r] = await db.select({ p: schema.presentations }).from(schema.slugRedirects).innerJoin(schema.presentations, eq(schema.presentations.id, schema.slugRedirects.presentationId)).where(eq(schema.slugRedirects.slug, slug)).limit(1);
  if (r) return { p: r.p, redirect: true };
  // Any name with the right short id still finds the deck (e.g. a typo in the name part).
  const sid = slug.match(/(?:^|-)([a-z2-9]{10})$/)?.[1];
  if (sid) {
    const [bySid] = await db.select().from(schema.presentations).where(eq(schema.presentations.shortId, sid)).limit(1);
    if (bySid) return { p: bySid, redirect: true };
  }
  return { p: null, redirect: false };
}

/** Text for share cards. Password decks never expose a description. */
export function shareMeta(p: Pres, url: string, locked: boolean) {
  const title = plain(p.title).slice(0, 120) || "Presentation";
  let description = "";
  if (p.status === "password") description = "Protected";
  else if (p.description) description = p.description;
  else {
    try {
      const doc = migrateDocument(p.document) as unknown as { slides: { subtitle?: string; body?: string; title?: string }[] };
      const s = doc.slides[0];
      description = plain(s?.subtitle || s?.body || "");
    } catch { /* empty */ }
  }
  description = description.slice(0, 200);
  void locked;
  const tags = [
    `<meta name="robots" content="${NOINDEX}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="Vellum">`,
    `<meta property="og:title" content="${escHtml(title)}">`,
    description ? `<meta property="og:description" content="${escHtml(description)}">` : "",
    description && p.status !== "password" ? `<meta name="description" content="${escHtml(description)}">` : "",
    `<meta property="og:url" content="${escHtml(url)}">`,
    `<meta name="twitter:card" content="summary">`,
    `<meta name="twitter:title" content="${escHtml(title)}">`,
    description ? `<meta name="twitter:description" content="${escHtml(description)}">` : "",
  ].filter(Boolean).join("\n");
  return { title, description, tags };
}

const baseHeaders = (cache: string) => ({ "content-type": "text/html; charset=utf-8", "cache-control": cache, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-robots-tag": NOINDEX });
/** Server-rendered public pages (unlock, not available) use the Vellum v2 tokens; light/dark follow the visitor's OS (no JS).
 *  Values mirror src/client/theme/tokens.json. Generated decks are never styled by this. */
const PUBLIC_PAGE_CSS = `@font-face{font-family:Geist;src:url(/fonts/app/geist-400-normal.woff2) format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:Geist;src:url(/fonts/app/geist-600-normal.woff2) format("woff2");font-weight:600;font-display:swap}
@font-face{font-family:"Space Grotesk";src:url(/fonts/space-grotesk-600-normal.woff2) format("woff2");font-weight:600;font-display:swap}
:root{color-scheme:dark;--bg:#141416;--surface:#1C1C1F;--border:#303034;--control:#71717A;--text:#EDEDEF;--muted:#A1A1AA;--primary:#F5C518;--onprimary:#09090B;--focus:#F5C518;--danger:#F87171;--edge:transparent}
@media (prefers-color-scheme:light){:root{color-scheme:light;--bg:#F5F5F6;--surface:#FFFFFF;--border:#DDDEE2;--control:#71717A;--text:#18181B;--muted:#52525B;--focus:#896300;--danger:#B91C1C;--edge:#896300}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;background:var(--bg);color:var(--text);font:400 16px/1.5 Geist,system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:min(400px,100%);padding:32px;border:1px solid var(--border);border-radius:12px;background:var(--surface)}
.top{display:flex;align-items:center;justify-content:space-between;margin-bottom:24px}
.lock{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;font-weight:600;color:var(--muted);border:1px solid var(--border);border-radius:999px;padding:2px 10px}
h1{font:600 24px/32px "Space Grotesk",Geist,system-ui,sans-serif;letter-spacing:-.01em;margin:16px 0 8px;overflow-wrap:anywhere}.top+h1{margin-top:0}
p{margin:0 0 24px;color:var(--muted);font-size:14px;line-height:22px}
label{display:block;font-size:13px;font-weight:600;margin-bottom:6px}
input{width:100%;min-height:44px;padding:11px 12px;border-radius:8px;border:1px solid var(--control);background:var(--surface);color:inherit;font:inherit;font-size:14px}
input:focus-visible{outline:2px solid var(--focus);outline-offset:0;border-color:var(--focus)}
input[aria-invalid=true]{border-color:var(--danger)}
button{margin-top:16px;width:100%;min-height:44px;border:1px solid var(--edge);border-radius:8px;background:var(--primary);color:var(--onprimary);font-family:inherit;font-size:14px;line-height:20px;font-weight:600;cursor:pointer}
button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.err{margin:0 0 16px;padding:10px 12px;border-radius:8px;border:1px solid var(--danger);color:var(--text);font-size:14px}
footer{font-size:12px;color:var(--muted)}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}`;
const MARK_SVG = `<svg width="28" height="28" viewBox="0 0 64 64" role="img" aria-label="Vellum"><path d="M4 9H18L32 43H21Z" fill="#F5C518"/><path d="M60 9H46L27 43L33 55Z" fill="#F5C518"/><path d="M43 9H34L27 25L32 37Z" fill="#C99408"/></svg>`;
const DECK_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' https: data:; connect-src 'none'; base-uri 'none'; form-action 'none'";

export function notFound() {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name=robots content=noindex><title>Not available · Vellum</title><style>${PUBLIC_PAGE_CSS}</style><body><main>${MARK_SVG}<h1>This presentation is not available</h1><p>The link may be wrong, or the owner stopped sharing it.</p></main></body></html>`, { status: 404, headers: { ...baseHeaders("no-store"), "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'" } });
}

// ---- password unlock cookie: exp.HMAC(id|password_version|exp) ----
const cookieName = (p: Pres) => `vp_${p.shortId ?? p.id.slice(0, 8)}`;
async function unlockSig(c: Context<AppEnv>, p: Pres, exp: number) {
  return hmac(await deriveKey(c.env.APP_ENCRYPTION_KEY, "vellum-deck-unlock-v1"), `${p.id}|${p.passwordVersion}|${exp}`);
}
async function isUnlocked(c: Context<AppEnv>, p: Pres) {
  const v = getCookie(c, cookieName(p));
  if (!v) return false;
  const [expS, sig] = v.split(".");
  const exp = Number(expS);
  if (!exp || exp < Date.now() / 1000 || !sig) return false;
  return safeEqual(sig, await unlockSig(c, p, exp));
}

function unlockPage(p: Pres, url: string, opts: { error?: string; status?: number } = {}) {
  const m = shareMeta(p, url, true);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${m.tags}
<title>${escHtml(m.title)} · Protected</title>
<style>
${PUBLIC_PAGE_CSS}
</style></head><body><main>
<div class="top">${MARK_SVG}<span class="lock"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>Protected</span></div>
<h1>${escHtml(m.title)}</h1><p>Enter the password you were given to view this presentation.</p>
${opts.error ? `<div class="err" id="err" role="alert">${escHtml(opts.error)}</div>` : ""}
<form method="post" action="${escHtml(new URL(url).pathname)}/unlock">
<label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required autofocus maxlength="200"${opts.error ? ' aria-invalid="true" aria-describedby="err"' : ""}>
<button type="submit">View presentation</button></form></main><footer>Shared with Vellum</footer></body></html>`;
  return new Response(html, { status: opts.status ?? 401, headers: { ...baseHeaders("no-store"), "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" } });
}

/** Injects share meta into a stored Vellum snapshot. */
function withMeta(res: Response | string, tags: string, headers: Record<string, string>) {
  const r = typeof res === "string" ? new Response(res) : res;
  return new HTMLRewriter().on("head", { element(el) { el.append(tags, { html: true }); } }).transform(new Response(r.body, { headers }));
}

function htmlWrapper(p: Pres, src: string, tags: string, contentOrigin: string) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${tags}
<title>${escHtml(plain(p.title))}</title>
<style>html,body{margin:0;height:100%;background:#000;overflow:hidden}iframe{display:block;border:0;width:100vw;height:100vh}</style></head>
<body><iframe src="${escHtml(src)}" title="${escHtml(plain(p.title))}" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" allow="fullscreen" allowfullscreen referrerpolicy="no-referrer"></iframe>
<script>document.querySelector("iframe").focus()</script></body></html>`;
  return new Response(html, { headers: { ...baseHeaders("private, no-store"), "content-security-policy": `default-src 'none'; frame-src ${contentOrigin}; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'` } });
}

async function serveDeck(c: Context<AppEnv>, p: Pres, url: string, viewerIsOwner: boolean) {
  const m = shareMeta(p, url, false);
  const cache = p.status === "public" ? "public, max-age=60" : "private, no-store";
  if (p.sourceKind === "html") {
    const src = p.uploadId ? await signedContentUrl(c.env, p.uploadId) : null;
    if (!src) return notFound();
    return htmlWrapper(p, src, m.tags, new URL(src).origin);
  }
  const headers = { ...baseHeaders(cache), "content-security-policy": DECK_CSP };
  if (p.status !== "draft" && p.publishedKey) {
    const obj = await c.env.BUCKET.get(p.publishedKey);
    if (obj) return withMeta(new Response(obj.body), m.tags, headers);
  }
  if (!viewerIsOwner) return notFound();
  // Owner preview of a draft (or a missing snapshot): live render, never cached.
  const html = await renderPresentation(c.var.db, p.document, p.designSnapshot, "publish");
  return withMeta(html, m.tags, { ...headers, "cache-control": "private, no-store" });
}

export async function handlePublic(c: Context<AppEnv>) {
  const slug = c.req.param("slug") ?? "";
  if (!/^[a-z0-9-]{3,80}$/.test(slug)) return notFound();
  const { p, redirect } = await resolveSlug(c, slug);
  if (!p || p.deletedAt) return notFound();
  const origin = new URL(c.req.url).origin;
  if (redirect) return c.redirect(`/p/${p.slug}`, 301);
  const url = `${origin}/p/${p.slug}`;
  const viewer = await loadUser(c).catch(() => null);
  const isOwner = viewer?.id === p.userId;
  if (p.status === "draft" && !isOwner) return notFound();
  if (p.status === "password" && !isOwner && !(await isUnlocked(c, p))) return unlockPage(p, url);
  return serveDeck(c, p, url, isOwner);
}

export async function handleUnlock(c: Context<AppEnv>) {
  const slug = c.req.param("slug") ?? "";
  if (!/^[a-z0-9-]{3,80}$/.test(slug)) return notFound();
  const { p } = await resolveSlug(c, slug);
  if (!p || p.deletedAt || p.status !== "password" || !p.passwordHash) return notFound();
  const self = new URL(c.req.url).origin;
  const origin = c.req.header("origin");
  if (origin && origin !== self && origin !== "null") return c.text("Cross-origin request blocked", 403);
  const url = `${self}/p/${p.slug}`;
  const rl = await rateLimit(c.var.db, `unlock:${clientIp(c)}:${p.id}`, 10, 900);
  if (!rl.ok) return unlockPage(p, url, { error: `Too many attempts. Try again in ${Math.ceil(rl.retryAfter / 60)} minutes.`, status: 429 });
  const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
  const password = typeof form.password === "string" ? form.password.slice(0, 200) : "";
  if (!password || !(await verifyPassword(password, p.passwordHash))) return unlockPage(p, url, { error: "That password is not right." });
  const exp = Math.floor(Date.now() / 1000) + UNLOCK_HOURS * 3600;
  setCookie(c, cookieName(p), `${exp}.${await unlockSig(c, p, exp)}`, { httpOnly: true, sameSite: "Lax", path: "/p/", maxAge: UNLOCK_HOURS * 3600, secure: url.startsWith("https:") });
  return c.redirect(`/p/${p.slug}`, 303);
}
