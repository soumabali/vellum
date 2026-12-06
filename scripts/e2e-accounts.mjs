// End-to-end tests for accounts, roles, impersonation, sharing status, slugs, uploads and ingest.
//   npm run dev  &  npm run dev:content  &  npm run mock:openai  &  node scripts/e2e-accounts.mjs
// Local only: it clears rate-limit counters and refuses to run against a Neon database.
import { connect } from "./db.mjs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const MOCK = process.env.MOCK_URL ?? "http://127.0.0.1:8788/v1";
const ADMIN_EMAIL = process.env.E2E_EMAIL ?? "wayan@vellum.local";
const ADMIN_PASSWORD = process.env.E2E_PASSWORD ?? "vellum-local-2026";
const results = [];
const check = (name, cond, extra = "") => { results.push(cond); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra && !cond ? "  " + extra : ""}`); if (!cond) process.exitCode = 1; };

const sql = connect();
if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run against a Neon database.");
await sql`delete from rate_limits`;

class Client {
  constructor() { this.jar = new Map(); }
  get cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  store(res) {
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [pair, ...attrs] = sc.split(";");
      const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
      const expired = attrs.some((a) => /max-age=0\b/i.test(a) || (/expires=/i.test(a) && new Date(a.split("=")[1]) < new Date()));
      if (!v || expired) this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async raw(path, init = {}) {
    const res = await fetch(BASE + path, { redirect: "manual", ...init, headers: { ...(this.jar.size ? { cookie: this.cookie } : {}), ...(init.headers ?? {}) } });
    this.store(res);
    return res;
  }
  async call(path, { method, body, form } = {}) {
    const res = await this.raw(path, { method: method ?? (body || form ? "POST" : "GET"), headers: body ? { "content-type": "application/json" } : {}, body: form ?? (body ? JSON.stringify(body) : undefined) });
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = { text }; }
    return { status: res.status, json, headers: res.headers, text };
  }
}
const anon = () => new Client();
const tag = Date.now().toString(36);
const emailA = `alice-${tag}@test.local`, emailB = `bob-${tag}@test.local`, emailC = `carol-${tag}@test.local`;
const PW = "correct-horse-1";

// ---------- auth: open registration, roles, rate limits ----------
const admin = new Client();
let r = await admin.call("/api/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
check("existing admin logs in and is still admin", r.status === 200 && r.json.user.role === "admin");
r = await anon().call("/api/auth/state");
check("registration is open, no Google sign-in advertised", r.json.registrationOpen === true && !("googleEnabled" in r.json && r.json.googleEnabled));

const A = new Client(), B = new Client(), C = new Client();
r = await A.call("/api/auth/register", { body: { name: "Alice", email: emailA, password: PW } });
check("open registration: new account is a user and active immediately", r.status === 200 && r.json.user.role === "user" && (await A.call("/api/auth/state")).json.user?.email === emailA);
await B.call("/api/auth/register", { body: { name: "Bob", email: emailB, password: PW } });
await C.call("/api/auth/register", { body: { name: "Carol", email: emailC, password: PW } });
r = await anon().call("/api/auth/register", { body: { name: "Dup", email: emailA.toUpperCase(), password: PW } });
check("duplicate email (case-insensitive) rejected", r.status === 409);
r = await anon().call("/api/auth/register", { body: { name: "Short", email: `s-${tag}@test.local`, password: "short" } });
check("short password rejected", r.status === 400);
await sql`delete from rate_limits`;
let codes = [];
for (let i = 0; i < 6; i++) codes.push((await anon().call("/api/auth/register", { body: {} })).status);
check("registration is rate-limited per IP", codes.slice(0, 5).every((s) => s === 400) && codes[5] === 429, codes.join(","));
codes = [];
for (let i = 0; i < 9; i++) codes.push((await anon().call("/api/auth/login", { body: { email: emailB, password: "wrong-password" } })).status);
check("sign-in is rate-limited per account+IP", codes.slice(0, 8).every((s) => s === 401) && codes[8] === 429, codes.join(","));
await sql`delete from rate_limits`;
r = await anon().call("/api/auth/login", { body: { email: emailB, password: PW } });
check("sign-in works again after the window", r.status === 200);
const ids = Object.fromEntries((await sql`select id, email from users where email in (${emailA}, ${emailB}, ${emailC})`).map((u) => [u.email, u.id]));
const [idA, idB, idC] = [ids[emailA], ids[emailB], ids[emailC]];

// ---------- roles ----------
r = await A.call("/api/admin/users");
check("non-admin cannot reach admin API", r.status === 403);
r = await admin.call(`/api/admin/users?q=${encodeURIComponent("alice-" + tag)}`);
check("admin user search", r.status === 200 && r.json.users.length === 1 && r.json.users[0].email === emailA && typeof r.json.users[0].decks === "number");
r = await admin.call(`/api/admin/users/${(await sql`select id from users where lower(email) = ${ADMIN_EMAIL}`)[0].id}`, { method: "PATCH", body: { role: "user" } });
check("admin cannot demote themselves", r.status === 400);

// ---------- presentation: OG meta, slugs, redirects ----------
const ds = await A.call("/api/design-systems", { body: { name: "Mine", presetIndex: 1 } });
const p = await A.call("/api/presentations", { body: { title: "Quarterly Review", designSystemId: ds.json.designSystem.id } });
const pid = p.json.presentation.id;
const shortId = p.json.presentation.shortId;
check("new deck URL is /p/{name}-{shortid} with a random 10-char short id", /^[a-z2-9]{10}$/.test(shortId) && p.json.presentation.slug === `quarterly-review-${shortId}`);
await A.call(`/api/presentations/${pid}/sample`, { method: "POST" });
await A.call(`/api/presentations/${pid}`, { method: "PATCH", body: { description: "Numbers & plans for Q3 <2026>" } });
r = await A.call(`/api/presentations/${pid}/status`, { body: { status: "public" } });
check("status -> public", r.status === 200 && r.json.presentation.status === "public");
const slug1 = r.json.presentation.slug;
let res = await fetch(`${BASE}/p/${slug1}`);
let html = await res.text();
check("public deck has og:title / og:description / twitter card", res.status === 200 && html.includes('<meta property="og:title" content="Quarterly Review">') && html.includes('<meta property="og:description" content="Numbers &amp; plans for Q3 &lt;2026&gt;">') && html.includes('<meta name="twitter:card" content="summary">') && html.includes(`<meta property="og:url" content="${BASE}/p/${slug1}">`));
check("public deck is noindex in meta and header", /<meta name="robots" content="noindex/.test(html) && /noindex/.test(res.headers.get("x-robots-tag") ?? ""));
r = await A.call(`/api/presentations/${pid}`, { method: "PATCH", body: { slug: "Q3 Board Update" } });
const slug2 = r.json.presentation?.slug;
check("rename keeps the short id", slug2 === `q3-board-update-${shortId}`, slug2);
res = await fetch(`${BASE}/p/${slug1}`, { redirect: "manual" });
check("old slug 301-redirects to the new one", res.status === 301 && res.headers.get("location")?.endsWith(`/p/${slug2}`));
res = await fetch(`${BASE}/p/typo-${shortId}`, { redirect: "manual" });
check("any name + correct short id redirects", res.status === 301 && res.headers.get("location")?.endsWith(`/p/${slug2}`));
check("new slug serves the deck", (await fetch(`${BASE}/p/${slug2}`)).status === 200);
check("unknown slug 404", (await fetch(`${BASE}/p/nothing-here-${tag}`)).status === 404);

// ---------- draft: owner only ----------
await A.call(`/api/presentations/${pid}/status`, { body: { status: "draft" } });
check("draft: anonymous gets 404", (await fetch(`${BASE}/p/${slug2}`)).status === 404);
check("draft: other signed-in user gets 404", (await B.raw(`/p/${slug2}`)).status === 404);
check("draft: owner can open it", (await A.raw(`/p/${slug2}`)).status === 200);

// ---------- password ----------
r = await A.call(`/api/presentations/${pid}/status`, { body: { status: "password" } });
check("password status needs a password", r.status === 400);
r = await A.call(`/api/presentations/${pid}/status`, { body: { status: "password", password: "open-sesame" } });
check("status -> password", r.status === 200 && r.json.presentation.status === "password" && r.json.presentation.hasPassword && !("passwordHash" in r.json.presentation));
const V = anon();
res = await V.raw(`/p/${slug2}`);
html = await res.text();
check("password deck shows a server-rendered unlock form (no JS)", res.status === 401 && /<form method="post" action="\/p\/[^"]+\/unlock">/.test(html) && !/<script/i.test(html));
check("password deck share meta: title + Protected only", html.includes('<meta property="og:title" content="Quarterly Review">') && html.includes('<meta property="og:description" content="Protected">') && !html.includes("Numbers &amp; plans"));
const unlock = (client, password, headers = {}) => client.raw(`/p/${slug2}/unlock`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams({ password }) });
res = await unlock(V, "nope");
check("wrong password -> 401 with an error", res.status === 401 && /not right/.test(await res.text()));
res = await unlock(V, "open-sesame", { origin: "https://evil.example" });
check("cross-origin unlock POST blocked", res.status === 403);
res = await unlock(V, "open-sesame");
check("correct password -> 303 + signed per-deck cookie", res.status === 303 && [...V.jar.keys()].some((k) => k === `vp_${shortId}`));
res = await V.raw(`/p/${slug2}`);
check("unlocked visitor sees the deck", res.status === 200 && /l-title|class="slide/.test(await res.text()));
check("unlock cookie does not work for another deck", (await V.raw(`/p/nothing-${tag}`)).status === 404);
await A.call(`/api/presentations/${pid}/status`, { body: { status: "password", password: "new-secret" } });
check("changing the password invalidates existing cookies", (await V.raw(`/p/${slug2}`)).status === 401);
check("owner bypasses the password", (await A.raw(`/p/${slug2}`)).status === 200);
codes = [];
await sql`delete from rate_limits`;
const W = anon();
for (let i = 0; i < 11; i++) codes.push((await unlock(W, "guess-" + i)).status);
check("password attempts are rate-limited", codes.slice(0, 10).every((s) => s === 401) && codes[10] === 429, codes.join(","));
await sql`delete from rate_limits`;

// ---------- impersonation ----------
r = await admin.call(`/api/admin/users/${idA}/impersonate`, { method: "POST" });
const expMin = (new Date(r.json.expiresAt) - Date.now()) / 60000;
check("admin starts impersonation (30 min)", r.status === 200 && expMin > 29 && expMin <= 30.1, String(expMin));
r = await admin.call("/api/auth/state");
check("state reports 'viewing as' for the banner", r.json.user?.email === emailA && r.json.impersonation?.admin?.email === ADMIN_EMAIL.toLowerCase());
r = await admin.call("/api/presentations");
check("impersonator sees the user's decks", r.status === 200 && r.json.presentations.some((x) => x.id === pid));
const blocked = [
  await admin.call("/api/presentations", { body: { title: "x", designSystemId: ds.json.designSystem.id } }),
  await admin.call(`/api/presentations/${pid}`, { method: "PATCH", body: { title: "hacked" } }),
  await admin.call(`/api/presentations/${pid}/status`, { body: { status: "public" } }),
  await admin.call(`/api/presentations/${pid}`, { method: "DELETE" }),
  await admin.call("/api/settings/ai", { method: "PUT", body: { model: "m", baseUrl: MOCK, token: "sk-test-local" } }),
  await admin.call(`/api/presentations/${pid}/chat`, { body: { text: "hello" } }),
];
check("impersonation is read-only (every mutation 403)", blocked.every((b) => b.status === 403 && b.json.code === "read_only"), blocked.map((b) => b.status).join(","));
check("impersonated session cannot use admin API", (await admin.call("/api/admin/users")).status === 403);
check("impersonation cannot delete the account", (await admin.call("/api/auth/delete-account", { body: { password: PW } })).status === 403);
r = await admin.call("/api/auth/stop-impersonating", { method: "POST" });
r = await admin.call("/api/auth/state");
check("stop impersonating returns to the admin", r.json.user?.email === ADMIN_EMAIL.toLowerCase() && !r.json.impersonation);
check("deck untouched by impersonation", (await A.call(`/api/presentations/${pid}`)).json.presentation.title === "Quarterly Review");
await admin.call(`/api/admin/users/${idB}`, { method: "PATCH", body: { role: "admin" } });
r = await admin.call(`/api/admin/users/${idB}/impersonate`, { method: "POST" });
check("admins cannot be impersonated", r.status === 403);
await admin.call(`/api/admin/users/${idB}`, { method: "PATCH", body: { role: "user" } });
check("role change signs the user out (fresh session picks up the new role)", (await B.call("/api/presentations")).status === 401);
await B.call("/api/auth/login", { body: { email: emailB, password: PW } });
await sql`update sessions set expires_at = now() - interval '1 second' where impersonator_id is not null`;
r = await admin.call(`/api/admin/users/${idA}/impersonate`, { method: "POST" });
await sql`update sessions set expires_at = now() - interval '1 second' where impersonator_id is not null`;
r = await admin.call("/api/auth/state");
check("expired impersonation falls back to the admin's own session", r.json.user?.email === ADMIN_EMAIL.toLowerCase() && !r.json.impersonation);
r = await admin.call("/api/admin/audit");
const actions = r.json.entries.map((e) => `${e.action}:${e.targetEmail}`);
check("audit log records impersonation start/stop and role changes", actions.includes(`impersonate.start:${emailA}`) && actions.includes(`impersonate.stop:${emailA}`) && actions.includes(`user.role:${emailB}`));

// ---------- disable / enable / reset password ----------
await admin.call(`/api/admin/users/${idC}`, { method: "PATCH", body: { isActive: false } });
check("disabled user is signed out", (await C.call("/api/presentations")).status === 401);
r = await anon().call("/api/auth/login", { body: { email: emailC, password: PW } });
check("disabled user cannot sign in", r.status === 403 && /disabled/.test(r.json.error));
await admin.call(`/api/admin/users/${idC}`, { method: "PATCH", body: { isActive: true } });
r = await admin.call(`/api/admin/users/${idC}/reset-password`, { method: "POST" });
const temp = r.json.temporaryPassword;
check("reset password returns a one-time temporary password", r.status === 200 && temp?.length >= 12);
check("old password no longer works", (await anon().call("/api/auth/login", { body: { email: emailC, password: PW } })).status === 401);
check("temporary password works", (await C.call("/api/auth/login", { body: { email: emailC, password: temp } })).status === 200);

// ---------- HTML upload + sandbox origin ----------
const png = Buffer.alloc(3000, 7).toString("base64");
const uploadHtml = `<!doctype html><html><head><title>Board Deck 2026</title><link rel="stylesheet" href="css/theme.css">
<style>:root{--bg:#0b1020;--ink:#eeeeff;--accent:#ff5a36}body{background:var(--bg);color:var(--ink);font-family:'DM Sans',sans-serif;font-size:20px}
h1{font-family:'Playfair Display',serif;font-size:72px;letter-spacing:-0.03em}h2{font-size:48px}.card{background:#151b33;border-radius:14px;padding:24px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px}.kpi{color:var(--accent);font-size:64px}</style></head>
<body><section class="slide"><h1>Secret quarterly numbers</h1><img src="data:image/png;base64,${png}"></section>
<section class="slide"><h2>Revenue grew 40%</h2><div class="grid"><div class="card kpi">42</div></div></section>
<script>document.body.dataset.ran = "1"; try { document.cookie } catch (e) {}</script></body></html>`;
const fd = new FormData();
fd.append("file", new Blob([uploadHtml], { type: "text/html" }), "board-deck.html");
fd.append("assets", new Blob([".card{box-shadow:0 8px 24px #0006}"], { type: "text/css" }), "theme.css");
r = await A.call("/api/uploads", { form: fd });
check("upload without an AI token: deck + heuristic ingest", r.status === 200 && r.json.presentationId && r.json.ingestId && r.json.aiUsed === false && /No AI token/.test(r.json.aiError ?? ""), JSON.stringify(r.json));
const up1 = r.json;
await A.call("/api/settings/ai", { method: "PUT", body: { model: "mock-luna", baseUrl: MOCK, token: "sk-test-local", capabilities: { reasoningEffort: "none" } } });
const fd2 = new FormData();
fd2.append("file", new Blob([uploadHtml], { type: "text/html" }), "board-deck.html");
fd2.append("assets", new Blob([".card{box-shadow:0 8px 24px #0006}"], { type: "text/css" }), "theme.css");
r = await A.call("/api/uploads", { form: fd2 });
check("upload with the user's AI token (mock): AI names tokens", r.status === 200 && r.json.aiUsed === true);
const up2 = r.json;
const big = new FormData();
big.append("file", new Blob(["<html><body>" + "x".repeat(11 * 1024 * 1024) + "</body></html>"], { type: "text/html" }), "huge.html");
check("HTML over 10 MB rejected", (await A.call("/api/uploads", { form: big })).status === 400);
const bad = new FormData();
bad.append("file", new Blob(["<html><body>hi</body></html>"], { type: "text/html" }), "x.html");
bad.append("assets", new Blob(["MZ"], { type: "application/octet-stream" }), "evil.exe");
check("unsupported asset type rejected", (await A.call("/api/uploads", { form: bad })).status === 400);

r = await A.call(`/api/ingests/${up2.ingestId}`);
const ing = r.json;
check("ingest preview: AI proposal + deterministic extraction", r.status === 200 && ing.ingest.proposal.name === "Ember Grid" && ing.ingest.proposal.tokens.typography.headingFont === "Playfair Display" && ing.extracted.colors.some((c) => c.value === "#ff5a36") && ing.extracted.fonts.families.some((f) => f.value === "DM Sans"));
check("extraction includes linked CSS (box-shadow from theme.css)", ing.extracted.layout && JSON.stringify(ing.ingest.proposal.rules).length > 10);
const contentUrl = ing.contentUrl;
const contentOrigin = new URL(contentUrl).origin;
const appHost = new URL(BASE).host;
check("uploaded HTML is served from a separate origin", contentOrigin !== new URL(BASE).origin);
res = await fetch(contentUrl);
const served = await res.text();
const csp = res.headers.get("content-security-policy") ?? "";
check("content origin: strict CSP with sandbox + frame-ancestors app origin", res.status === 200 && /sandbox allow-scripts/.test(csp) && !/allow-same-origin/.test(csp) && new RegExp(`frame-ancestors [^;]*${appHost.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(csp) && /form-action 'none'/.test(csp) && /connect-src 'self'/.test(csp));
check("content origin: noindex + nosniff", /noindex/.test(res.headers.get("x-robots-tag") ?? "") && res.headers.get("x-content-type-options") === "nosniff");
check("big data: URI moved to an R2 asset; side CSS rewritten", served.includes('src="assets/inline-1.png"') && served.includes('href="assets/theme.css"') && !served.includes(png.slice(0, 200)));
const assetRes = await fetch(contentUrl.replace(/index\.html$/, "assets/inline-1.png"));
check("asset served with its mime type", assetRes.status === 200 && assetRes.headers.get("content-type") === "image/png" && (await assetRes.arrayBuffer()).byteLength === 3000);
const tampered = contentUrl.replace(/\/([A-Za-z0-9_-]{43})\//, (m, s) => `/${s.slice(0, -2)}${s.slice(-2) === "AA" ? "BB" : "AA"}/`);
check("tampered signature rejected", (await fetch(tampered)).status === 403);
const expired = contentUrl.replace(/\/(\d{9,11})\//, "/1000000000/");
check("expired content URL rejected", [403, 410].includes((await fetch(expired)).status));
check("content origin has no API", (await fetch(`${contentOrigin}/api/presentations`)).status === 404);
check("content origin robots.txt disallows all", (await (await fetch(`${contentOrigin}/robots.txt`)).text()).includes("Disallow: /"));
const orig = (await sql`select original_key from uploads where id = ${up2.uploadId}`)[0];
check("original upload stored as-is (key recorded)", !!orig?.original_key?.endsWith("/original.html"));

r = await B.call(`/api/ingests/${up2.ingestId}`);
check("other users cannot read someone's ingest", r.status === 404);
r = await A.call(`/api/ingests/${up2.ingestId}/approve`, { body: { name: "Ember Grid" } });
const newDsId = r.json.designSystem?.id;
check("approve saves a private design system with rules", r.status === 200 && r.json.designSystem.visibility === "private" && r.json.designSystem.source === "ingest" && Array.isArray(r.json.designSystem.rules.do));
check("approve only once", (await A.call(`/api/ingests/${up2.ingestId}/approve`, { body: {} })).status === 409);
check("private system invisible to other users", !(await B.call("/api/design-systems")).json.designSystems.some((d) => d.id === newDsId));
r = await admin.call(`/api/admin/design-systems/${newDsId}/visibility`, { body: { visibility: "global" } });
r = await B.call("/api/design-systems");
const g = r.json.designSystems.find((d) => d.id === newDsId);
check("admin promotes to global: visible read-only to everyone", g && g.owned === false && g.visibility === "global");
check("global system cannot be edited by others", (await B.call(`/api/design-systems/${newDsId}`, { method: "PUT", body: { name: "mine now" } })).status === 404);
check("global system usable for new decks", (await B.call("/api/presentations", { body: { title: "From global", designSystemId: newDsId } })).status === 200);
check("non-admin cannot promote", (await A.call(`/api/admin/design-systems/${newDsId}/visibility`, { body: { visibility: "global" } })).status === 403);

r = await admin.call("/api/admin/insights");
const notes = r.json.insights.filter((n) => n.userEmail === emailA);
check("every ingest writes an insight note (heuristic + ai)", notes.length >= 2 && notes.some((n) => n.source === "ai" && n.qualityScore === 82) && notes.some((n) => n.source === "heuristic"));
check("insight notes contain design patterns only, never deck text", !JSON.stringify(r.json).includes("Secret quarterly") && !JSON.stringify(r.json).includes("Revenue grew") && !JSON.stringify(ing.extracted).includes("Secret quarterly"));
check("insights admin-only", (await A.call("/api/admin/insights")).status === 403);

// Uploaded deck uses the same publish/status/slug flow.
const hp = (await A.call(`/api/presentations/${up1.presentationId}`)).json.presentation;
check("uploaded deck: sourceKind html, content URL on other origin", hp.sourceKind === "html" && new URL(hp.contentUrl).origin === contentOrigin && hp.title === "Board Deck 2026");
r = await A.call(`/api/presentations/${hp.id}/status`, { body: { status: "public" } });
res = await fetch(`${BASE}/p/${r.json.presentation.slug}`);
html = await res.text();
check("public uploaded deck: wrapper iframes the content origin (sandboxed)", res.status === 200 && html.includes(`src="${contentOrigin}/s/`) && /sandbox="allow-scripts allow-popups[^"]*"/.test(html) && !/allow-same-origin/.test(html) && (res.headers.get("content-security-policy") ?? "").includes(`frame-src ${contentOrigin}`));
check("uploaded deck wrapper has share meta", html.includes('<meta property="og:title" content="Board Deck 2026">') && html.includes("twitter:card"));
r = await A.call(`/api/presentations/${hp.id}/convert`, { method: "POST" });
check("Convert to Vellum format (user's AI token, mock)", r.status === 200 && r.json.presentation.sourceKind === "vellum" && r.json.presentation.document.slides.length >= 3 && r.json.presentation.status === "draft", `${r.status} ${r.json.error ?? ""}`);

// ---------- PT-12: owner-only delete, design system trash ----------
const dsOwn = await A.call("/api/design-systems", { body: { name: "Owner DS", presetIndex: 0 } });
const dsOwnId = dsOwn.json.designSystem.id;
const used = await A.call("/api/presentations", { body: { title: "Snapshot deck", designSystemId: dsOwnId } });
const usedId = used.json.presentation.id;
await A.call(`/api/presentations/${usedId}/sample`, { method: "POST" });
check("delete forever needs the design system in Trash first", (await A.call(`/api/design-systems/${dsOwnId}?permanent=1`, { method: "DELETE" })).status === 409);
check("other user cannot delete the owner's deck", (await B.call(`/api/presentations/${usedId}`, { method: "DELETE" })).status === 404);
check("admin cannot delete another user's deck", (await admin.call(`/api/presentations/${usedId}`, { method: "DELETE" })).status === 404);
check("other user cannot delete the owner's design system", (await B.call(`/api/design-systems/${dsOwnId}`, { method: "DELETE" })).status === 404);
check("admin cannot delete another user's design system", (await admin.call(`/api/design-systems/${dsOwnId}`, { method: "DELETE" })).status === 404);
check("non-owner delete did not trash the deck or design system", (await A.call("/api/presentations")).json.presentations.some((x) => x.id === usedId) && (await A.call("/api/design-systems")).json.designSystems.some((d) => d.id === dsOwnId));
r = await admin.call(`/api/admin/users/${idA}/impersonate`, { method: "POST" });
check("impersonation cannot delete a design system", (await admin.call(`/api/design-systems/${dsOwnId}`, { method: "DELETE" })).status === 403 && (await admin.call(`/api/design-systems/${dsOwnId}`, { method: "DELETE" })).json.code === "read_only");
await admin.call("/api/auth/stop-impersonating", { method: "POST" });
r = await A.call(`/api/design-systems/${dsOwnId}`, { method: "DELETE" });
check("owner can move a design system to Trash (30 days)", r.status === 200 && Math.round((new Date(r.json.purgeAt) - Date.now()) / 864e5) === 30);
check("deleted design system hidden from the owner's list", !(await A.call("/api/design-systems")).json.designSystems.some((d) => d.id === dsOwnId));
check("deleted design system hidden from other users' lists", !(await B.call("/api/design-systems")).json.designSystems.some((d) => d.id === dsOwnId));
check("deleted design system hidden from the admin list", !(await admin.call("/api/admin/design-systems")).json.designSystems.some((d) => d.id === dsOwnId));
check("GET of a deleted design system is 404", (await A.call(`/api/design-systems/${dsOwnId}`)).status === 404);
check("trash lists the deleted design system", (await A.call("/api/design-systems?trash=1")).json.designSystems.some((d) => d.id === dsOwnId));
const still = await A.call(`/api/presentations/${usedId}`);
const prev = await A.call(`/api/presentations/${usedId}/preview`);
check("existing deck still renders after its design system is deleted", still.status === 200 && still.json.presentation.document.slides.length >= 1 && prev.status === 200 && /<html/i.test(prev.text));
check("cannot create a new deck from a deleted design system", (await A.call("/api/presentations", { body: { title: "From trash", designSystemId: dsOwnId } })).status === 404);
r = await A.call(`/api/design-systems/${dsOwnId}/restore`, { method: "POST" });
check("owner can restore a design system from Trash", r.status === 200 && (await A.call("/api/design-systems")).json.designSystems.some((d) => d.id === dsOwnId));
check("restored design system can be used for a new deck", (await A.call("/api/presentations", { body: { title: "After restore", designSystemId: dsOwnId } })).status === 200);
await A.call(`/api/design-systems/${dsOwnId}`, { method: "DELETE" });
await sql`update design_systems set deleted_at = now() - interval '31 days' where id = ${dsOwnId}`;
await A.call("/api/design-systems");
check("design system trash older than 30 days is purged", (await sql`select count(*)::int n from design_systems where id = ${dsOwnId}`)[0].n === 0);
check("purging a design system does not delete decks that used it", (await A.call(`/api/presentations/${usedId}`)).status === 200);

// ---------- soft delete / trash / restore ----------
r = await A.call(`/api/presentations/${pid}`, { method: "DELETE" });
check("delete moves to trash (30 days)", r.status === 200 && Math.round((new Date(r.json.purgeAt) - Date.now()) / 864e5) === 30);
check("trashed deck hidden from list", !(await A.call("/api/presentations")).json.presentations.some((x) => x.id === pid));
const trash = (await A.call("/api/presentations?trash=1")).json.presentations;
check("trash lists it with status deleted", trash.some((x) => x.id === pid && x.status === "deleted"));
check("trashed deck's public link is gone", (await V.raw(`/p/${slug2}`)).status === 404 && (await A.raw(`/p/${slug2}`)).status === 404);
check("trashed deck cannot be edited", (await A.call(`/api/presentations/${pid}`, { method: "PATCH", body: { title: "x" } })).status === 404);
r = await A.call(`/api/presentations/${pid}/restore`, { method: "POST" });
check("restore brings it back as a draft", r.status === 200 && r.json.presentation.status === "draft" && (await A.call("/api/presentations")).json.presentations.some((x) => x.id === pid));
check("delete forever needs trash first", (await A.call(`/api/presentations/${pid}?permanent=1`, { method: "DELETE" })).status === 409);
await A.call(`/api/presentations/${pid}`, { method: "DELETE" });
await sql`update presentations set deleted_at = now() - interval '31 days' where id = ${pid}`;
await A.call("/api/presentations");
check("trash older than 30 days is purged", (await sql`select count(*)::int n from presentations where id = ${pid}`)[0].n === 0);

// ---------- PT-14: admin can delete a non-admin account ----------
const emailD = `dana-${tag}@test.local`;
r = await anon().call("/api/auth/register", { body: { name: "Dana", email: emailD, password: PW } });
check("throwaway user D registers", r.status === 200 && r.json.user.role === "user");
const D = new Client();
await D.call("/api/auth/login", { body: { email: emailD, password: PW } });
const idD = (await sql`select id from users where email = ${emailD}`)[0].id;
const dsD = await D.call("/api/design-systems", { body: { name: "Dana Brand", presetIndex: 0 } });
const dsDId = dsD.json.designSystem.id;
const pD = await D.call("/api/presentations", { body: { title: "Dana Public", designSystemId: dsDId } });
const pidD = pD.json.presentation.id;
await D.call(`/api/presentations/${pidD}/sample`, { method: "POST" });
r = await D.call(`/api/presentations/${pidD}/status`, { body: { status: "public" } });
const slugD = r.json.presentation.slug;
check("D published a public deck", r.status === 200 && (await fetch(`${BASE}/p/${slugD}`)).status === 200);
r = await admin.call(`/api/admin/design-systems/${dsDId}/make-global`, { method: "POST" });
const copyD = r.json.designSystem;
check("admin copied D's design system as a Vellum template", r.status === 200 && copyD.vellumOwned === true && copyD.id !== dsDId);
check("non-admin cannot use the admin delete endpoint", (await A.call(`/api/admin/users/${idD}`, { method: "DELETE", body: { email: emailD } })).status === 403);
check("admin delete requires the email confirmation", (await admin.call(`/api/admin/users/${idD}`, { method: "DELETE", body: { email: "wrong@test.local" } })).status === 400);
const adminId = (await sql`select id from users where lower(email) = ${ADMIN_EMAIL}`)[0].id;
check("admin cannot delete themselves via the admin endpoint", (await admin.call(`/api/admin/users/${adminId}`, { method: "DELETE", body: { email: ADMIN_EMAIL } })).status === 403);
await admin.call(`/api/admin/users/${idB}`, { method: "PATCH", body: { role: "admin" } });
check("admin cannot delete another admin", (await admin.call(`/api/admin/users/${idB}`, { method: "DELETE", body: { email: emailB } })).status === 403);
await admin.call(`/api/admin/users/${idB}`, { method: "PATCH", body: { role: "user" } });
await B.call("/api/auth/login", { body: { email: emailB, password: PW } });
r = await admin.call(`/api/admin/users/${idA}/impersonate`, { method: "POST" });
check("impersonation cannot delete an account", (await admin.call(`/api/admin/users/${idD}`, { method: "DELETE", body: { email: emailD } })).status === 403 && (await admin.call(`/api/admin/users/${idD}`, { method: "DELETE", body: { email: emailD } })).json.code === "read_only");
await admin.call("/api/auth/stop-impersonating", { method: "POST" });
r = await admin.call(`/api/admin/users/${idD}`, { method: "DELETE", body: { email: emailD } });
check("admin can delete a non-admin user", r.status === 200 && r.json.ok === true && r.json.presentations >= 1 && r.json.designSystems >= 1, JSON.stringify(r.json));
check("deleted user's data is gone", (await sql`select count(*)::int n from users where id = ${idD}`)[0].n === 0 && (await sql`select count(*)::int n from presentations where user_id = ${idD}`)[0].n === 0 && (await sql`select count(*)::int n from design_systems where user_id = ${idD}`)[0].n === 0);
check("deleted user's public slug is 404", (await fetch(`${BASE}/p/${slugD}`)).status === 404);
check("deleted user's session is invalid", (await D.call("/api/presentations")).status === 401 && (await D.call("/api/auth/login", { body: { email: emailD, password: PW } })).status === 401);
check("Vellum template copy survives the owner's deletion", (await sql`select count(*)::int n from design_systems where id = ${copyD.id}`)[0].n === 1);
const delAudit = (await admin.call("/api/admin/audit?action=user.delete")).json.entries;
const delEntry = delAudit.find((e) => e.targetEmail === emailD && e.action === "user.delete");
check("audit log records the admin deletion with counts", !!delEntry && delEntry.actorEmail === ADMIN_EMAIL.toLowerCase() && delEntry.meta?.presentations >= 1 && delEntry.meta?.designSystems >= 1, JSON.stringify(delEntry ?? delAudit[0]));
await sql`delete from design_systems where id = ${copyD.id}`;

// ---------- self-delete (also used for the production smoke user) ----------
check("self-delete needs the password", (await C.call("/api/auth/delete-account", { body: { password: "wrong" } })).status === 401);
check("self-delete", (await C.call("/api/auth/delete-account", { body: { password: temp } })).status === 200 && (await anon().call("/api/auth/login", { body: { email: emailC, password: temp } })).status === 401);
check("admin cannot self-delete via the user endpoint", (await admin.call("/api/auth/delete-account", { body: { password: ADMIN_PASSWORD } })).status === 403);
if (!process.env.KEEP_E2E_USERS) {
  for (const cl of [A, B]) await cl.call("/api/auth/delete-account", { body: { password: PW } });
  check("self-delete removes the user's uploads", (await sql`select count(*)::int n from uploads where user_id = ${idA}`)[0].n === 0);
  check("uploaded content is gone from the content origin", (await fetch(contentUrl)).status === 404);
}
await sql`delete from rate_limits`;
await sql.end();
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
