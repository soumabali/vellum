// PT-7 follow-up: per-user theme, duplicate, export (HTML + PDF print view), always-dark public pages, scope widening.
//   npm run dev  &  npm run dev:content  &  npm run mock:openai  &  node scripts/e2e-pt7.mjs
// Local only: refuses to run against Neon.
import fs from "node:fs";
import { connect } from "./db.mjs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const MOCK = process.env.MOCK_URL ?? "http://127.0.0.1:8788/v1";
const ADMIN_EMAIL = process.env.E2E_EMAIL ?? "wayan@vellum.local";
const ADMIN_PASSWORD = process.env.E2E_PASSWORD ?? "vellum-local-2026";
let passed = 0, total = 0;
const check = (name, cond, extra = "") => { total++; if (cond) passed++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra && !cond ? "  " + extra : ""}`); if (!cond) process.exitCode = 1; };

const sql = connect();
if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run against a Neon database.");
await sql`delete from rate_limits`;

class Client {
  constructor() { this.jar = new Map(); }
  get cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  store(res) {
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [pair, ...attrs] = sc.split(";");
      const i = pair.indexOf("="); const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
      const expired = attrs.some((a) => /max-age=0\b/i.test(a));
      if (!v || expired) this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async raw(path, init = {}) {
    const res = await fetch(BASE + path, { redirect: "manual", ...init, headers: { ...(this.jar.size ? { cookie: this.cookie } : {}), ...(init.headers ?? {}) } });
    this.store(res); return res;
  }
  async call(path, { method, body, form } = {}) {
    const res = await this.raw(path, { method: method ?? (body || form ? "POST" : "GET"), headers: body ? { "content-type": "application/json" } : {}, body: form ?? (body ? JSON.stringify(body) : undefined) });
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = { text }; }
    return { status: res.status, json, headers: res.headers, text };
  }
}
const tag = Date.now().toString(36);
const PW = "correct-horse-1";
const A = new Client(), B = new Client(), admin = new Client();
await A.call("/api/auth/register", { body: { name: "Tia", email: `tia-${tag}@test.local`, password: PW } });
await B.call("/api/auth/register", { body: { name: "Udi", email: `udi-${tag}@test.local`, password: PW } });
let r = await admin.call("/api/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
check("admin signs in", r.status === 200);
const idA = (await sql`select id from users where email = ${`tia-${tag}@test.local`}`)[0].id;
await A.call("/api/settings/ai", { method: "PUT", body: { model: "mock-luna", baseUrl: MOCK, token: "sk-test-local", capabilities: { reasoningEffort: "none" } } });

// ---------- theme persistence ----------
r = await A.call("/api/auth/state");
check("theme is null until the user chooses one (device choice is not overridden)", r.json.user.theme === null, JSON.stringify(r.json.user));
check("theme requires sign-in", (await new Client().call("/api/settings/theme", { method: "PUT", body: { theme: "dark" } })).status === 401);
for (const bad of ["blue", "", null, 3]) {
  r = await A.call("/api/settings/theme", { method: "PUT", body: { theme: bad } });
  check(`invalid theme ${JSON.stringify(bad)} rejected`, r.status === 400);
}
r = await A.call("/api/settings/theme", { method: "PUT", body: { theme: "light" } });
check("PUT /settings/theme saves light", r.status === 200 && r.json.theme === "light");
const A2 = new Client();
r = await A2.call("/api/auth/login", { body: { email: `tia-${tag}@test.local`, password: PW } });
check("theme is returned on login (new device)", r.json.user.theme === "light");
check("theme is returned from /auth/state", (await A2.call("/api/auth/state")).json.user.theme === "light");
await A2.call("/api/settings/theme", { method: "PUT", body: { theme: "system" } });
check("changing it syncs to the other session", (await A.call("/api/auth/state")).json.user.theme === "system");
check("another user's theme is untouched", (await B.call("/api/auth/state")).json.user.theme === null);
r = await admin.call(`/api/admin/users/${idA}/impersonate`, { method: "POST" });
const blocked = await admin.call("/api/settings/theme", { method: "PUT", body: { theme: "dark" } });
check("impersonation cannot change the user's theme (read-only)", blocked.status === 403);
await admin.call("/api/auth/stop-impersonating", { method: "POST" });
check("theme unchanged after impersonation", (await A.call("/api/auth/state")).json.user.theme === "system");
check("the existing admin account keeps working and has no forced theme change", (await admin.call("/api/auth/state")).json.user.email === ADMIN_EMAIL.toLowerCase());

// ---------- fixtures ----------
const dsr = await A.call("/api/design-systems", { body: { name: "Mine", presetIndex: 1 } });
const ds = dsr.json.designSystem ?? dsr.json;
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/company-direction-2027.json", import.meta.url), "utf8"));
const mk = async (title) => {
  const c = await A.call("/api/presentations", { body: { title, designSystemId: ds.id } });
  const put = await A.call(`/api/presentations/${c.json.presentation.id}/document`, { method: "PUT", body: { document: fixture } });
  return put.json.presentation;
};
let deck = await mk("Strategy Review");
await A.call(`/api/presentations/${deck.id}/save`, { body: { label: "Checkpoint one" } });
r = await A.call(`/api/presentations/${deck.id}/status`, { body: { status: "password", password: "open-sesame-1" } });
check("source deck is password-protected with several revisions", r.status === 200 && r.json.presentation.status === "password" && r.json.presentation.revision >= 2, r.text.slice(0, 200));
const src = (await A.call(`/api/presentations/${deck.id}`)).json.presentation;

// ---------- duplicate ----------
r = await A.call(`/api/presentations/${deck.id}/duplicate`, { method: "POST" });
const dup = r.json.presentation;
check("duplicate creates a deck", r.status === 200 && dup && dup.id !== deck.id, r.text.slice(0, 200));
check("duplicate title gets '(copy)'", dup.title === `${src.title} (copy)` && dup.document.title === dup.title);
check("duplicate is a draft with no password", dup.status === "draft" && dup.hasPassword === false && !JSON.stringify(dup).includes("open-sesame"));
check("duplicate has a new slug and short id", dup.slug !== src.slug && dup.slug.startsWith("company-direction-2027-copy-") && dup.shortId !== src.shortId);
check("duplicate content equals the source slides", JSON.stringify(dup.document.slides) === JSON.stringify(src.document.slides) && dup.document.slides.length === 8);
const dupFull = (await A.call(`/api/presentations/${dup.id}`)).json;
check("duplicate revisions are reset to the current content", dupFull.revisions.min === dupFull.revisions.current && dupFull.revisions.max === dupFull.revisions.current && dupFull.revisions.current >= 1, JSON.stringify(dupFull.revisions));
check("duplicate starts with no chat history or attachments", dupFull.messages.length === 0 && dupFull.files.length === 0);
check("duplicate is not public", (await fetch(`${BASE}/p/${dup.slug}`)).status === 404);
check("source deck unchanged by duplicating", (await A.call(`/api/presentations/${deck.id}`)).json.presentation.status === "password");
check("duplicating twice gives distinct links", (await A.call(`/api/presentations/${deck.id}/duplicate`, { method: "POST" })).json.presentation.slug !== dup.slug);
check("duplicate of a copy does not stack '(copy) (copy)'", (await A.call(`/api/presentations/${dup.id}/duplicate`, { method: "POST" })).json.presentation.title === `${src.title} (copy)`);
check("other users cannot duplicate it", (await B.call(`/api/presentations/${deck.id}/duplicate`, { method: "POST" })).status === 404);
check("signed-out cannot duplicate", (await new Client().call(`/api/presentations/${deck.id}/duplicate`, { method: "POST" })).status === 401);
await admin.call(`/api/admin/users/${idA}/impersonate`, { method: "POST" });
check("impersonation (read-only) cannot duplicate", (await admin.call(`/api/presentations/${deck.id}/duplicate`, { method: "POST" })).status === 403);
check("impersonation cannot export", (await admin.call(`/api/presentations/${deck.id}/export/html`)).status === 403);
await admin.call("/api/auth/stop-impersonating", { method: "POST" });

// ---------- export HTML ----------
let res = await A.raw(`/api/presentations/${deck.id}/export/html`);
const html = await res.text();
check("export HTML downloads as an attachment named after the title", res.status === 200 && /attachment; filename="company-direction-2027\.html"/.test(res.headers.get("content-disposition") ?? ""), res.headers.get("content-disposition"));
check("export is private and not cached", /no-store/.test(res.headers.get("cache-control") ?? ""));
check("export is a full HTML document with all slides", /^<!doctype html>/i.test(html) && (html.match(/<section\b[^>]*class="[^"]*\bslide\b/g) ?? []).length >= 8);
check("export inlines fonts as data URIs", /@font-face[^}]*url\(["']?data:font\/woff2;base64,/.test(html) && !/url\(["']?\/fonts\//.test(html));
check("export has no references to the app origin (works offline)", !/(src|href)=["']\/(?!\/)/.test(html) && !/url\(["']?\/(?!\/)/.test(html) && !html.includes(BASE) && !/<script[^>]+\bsrc=/i.test(html) && !/<link\b[^>]+stylesheet/i.test(html));
check("export contains no secrets or account data", !html.includes("sk-test-local") && !html.includes(`tia-${tag}`) && !html.includes("open-sesame"));
check("export carries the deck's own CSS, not app theme tokens", html.includes("@media print") && !html.includes("data-theme") && !html.includes("--accent-fg"));
check("export of another user's deck is 404", (await B.call(`/api/presentations/${deck.id}/export/html`)).status === 404);
check("export requires sign-in", (await new Client().call(`/api/presentations/${deck.id}/export/html`)).status === 401);
const empty = (await A.call("/api/presentations", { body: { title: "Empty", designSystemId: ds.id } })).json.presentation;
check("exporting an empty deck explains why it can't", (await A.call(`/api/presentations/${empty.id}/export/html`)).status === 400);
// the export really works without the server: run it with the network blocked in a real browser, if one is available
// (done in scripts/ui-check.mjs); here we only assert there is nothing left to fetch.

// ---------- export PDF (print view) ----------
res = await A.raw(`/api/presentations/${deck.id}/export/pdf`);
const pv = await res.text();
check("PDF export is the print view (HTML), owner only", res.status === 200 && /text\/html/.test(res.headers.get("content-type") ?? "") && /\bprint\(\)/.test(pv));
check("print view uses one 16:9 slide per page", /@page\s*\{[^}]*size:\s*1920px 1080px/.test(pv) && /break-after:\s*page/.test(pv));
check("print view runs under a sandboxed CSP (no network, only its own inline script)", /default-src 'none'/.test(res.headers.get("content-security-policy") ?? "") && /script-src 'unsafe-inline'/.test(res.headers.get("content-security-policy") ?? ""));
check("print view: other users and signed-out get nothing", (await B.call(`/api/presentations/${deck.id}/export/pdf`)).status === 404 && (await new Client().call(`/api/presentations/${deck.id}/export/pdf`)).status === 401);

// ---------- uploaded HTML: duplicate + export ----------
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const uploadHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Board Deck</title><link rel="stylesheet" href="theme.css"><style>body{background:#0b1020;color:#fff;font-family:'Playfair Display',serif}</style></head>
<body><section class="slide"><h1>Board numbers</h1><img src="logo.png" alt=""><img src="data:image/png;base64,${png}" alt=""></section><section class="slide"><h2>Growth</h2></section>
<script src="app.js"></script></body></html>`;
const fd = new FormData();
fd.append("file", new Blob([uploadHtml], { type: "text/html" }), "board-deck.html");
fd.append("assets", new Blob([".slide{padding:40px;background:url(logo.png)}"], { type: "text/css" }), "theme.css");
fd.append("assets", new Blob([Buffer.from(png, "base64")], { type: "image/png" }), "logo.png");
fd.append("assets", new Blob(["document.body.dataset.ok='1'"], { type: "text/javascript" }), "app.js");
r = await A.call("/api/uploads", { form: fd });
check("uploaded HTML deck with side files created", r.status === 200 && r.json.presentationId, r.text.slice(0, 200));
const upId = r.json.presentationId;
const up = (await A.call(`/api/presentations/${upId}`)).json.presentation;
res = await A.raw(`/api/presentations/${upId}/export/html`);
const uh = await res.text();
check("uploaded deck export inlines its CSS, JS and images", res.status === 200 && uh.includes(".slide{padding:40px") && uh.includes("document.body.dataset.ok") && !/<link\b[^>]+theme\.css/.test(uh) && !/src="app\.js"/.test(uh) && !/src="logo\.png"/.test(uh) && uh.includes("data:image/png;base64"), uh.slice(0, 600));
check("uploaded deck export has no reference to the content origin", !uh.includes(new URL(up.contentUrl).origin));
check("PDF is not offered for uploaded HTML decks (no slide structure)", (await A.call(`/api/presentations/${upId}/export/pdf`)).status === 400);
r = await A.call(`/api/presentations/${upId}/duplicate`, { method: "POST" });
const ud = r.json.presentation;
check("uploaded deck duplicates as an uploaded deck, draft, '(copy)'", r.status === 200 && ud.sourceKind === "html" && ud.status === "draft" && ud.title.endsWith("(copy)") && ud.uploadId !== up.uploadId, r.text.slice(0, 200));
const dupUrl = (await A.call(`/api/presentations/${ud.id}`)).json.presentation.contentUrl;
check("copy is served from its own R2 prefix", !!dupUrl && dupUrl !== up.contentUrl && (await fetch(dupUrl)).status === 200 && (await fetch(dupUrl.replace(/index\.html$/, "assets/logo.png"))).status === 200 && (await fetch(dupUrl.replace(/index\.html$/, "assets/theme.css"))).status === 200, dupUrl);
await A.call(`/api/presentations/${upId}`, { method: "DELETE" });
await A.call(`/api/presentations/${upId}?permanent=1`, { method: "DELETE" });
check("deleting the original does not break the copy (assets were copied)", (await fetch(dupUrl)).status === 200 && (await fetch(dupUrl.replace(/index\.html$/, "assets/logo.png"))).status === 200);
r = await A.raw(`/api/presentations/${ud.id}/export/html`);
check("copy exports like the original", r.status === 200 && (await r.text()).includes("document.body.dataset.ok"));

// ---------- public pages are always dark ----------
const unlock = await (await fetch(`${BASE}/p/${src.slug}`)).text();
check("password page has the unlock form", /type="password"/.test(unlock));
check("password page is always dark: no light scheme, no OS-driven switch", !/prefers-color-scheme/.test(unlock) && /color-scheme:dark/.test(unlock) && !/color-scheme:light/.test(unlock));
const nf = await fetch(`${BASE}/p/does-not-exist-zzz`);
const nfh = await nf.text();
check("404 page is always dark too", nf.status === 404 && !/prefers-color-scheme/.test(nfh) && /color-scheme:dark/.test(nfh));

// ---------- scope: wording still widens, whatever the selector sent ----------
const rg = await mk("Scope check");
const one = rg.document.slides[0].id;
r = await A.call(`/api/presentations/${rg.id}/chat`, { body: { text: "coba regenerate ulang semuanya di semua slide, aku kurang suka tampilannya", activeSlideIds: [one] } });
check("'semua slide' with 'Focus: slide N' selected still regenerates all slides (server widens from wording)", r.status === 200 && r.json.changed === true && r.json.opCount === rg.document.slides.length, `status=${r.status} ops=${r.json.opCount}/${rg.document.slides.length} ${r.json.error ?? ""}`);

// ---------- cleanup of this run's data only ----------
for (const p of (await A.call("/api/presentations")).json.presentations) { await A.call(`/api/presentations/${p.id}`, { method: "DELETE" }); await A.call(`/api/presentations/${p.id}?permanent=1`, { method: "DELETE" }); }
console.log(`\n${passed}/${total} checks passed`);
await sql.end?.();
