// End-to-end smoke test against a running dev server + the mock provider.
//   npm run dev  &  npm run mock:openai  &  node scripts/e2e.mjs
// Uses E2E_EMAIL / E2E_PASSWORD (registers them as the first user on an empty DB).
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const MOCK = process.env.MOCK_URL ?? "http://127.0.0.1:8788/v1";
const EMAIL = process.env.E2E_EMAIL ?? "wayan@vellum.local";
const PASSWORD = process.env.E2E_PASSWORD ?? "vellum-local-2026";
let cookie = "";
const results = [];
const check = (name, cond, extra = "") => { results.push([cond ? "PASS" : "FAIL", name]); console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); if (!cond) process.exitCode = 1; };

async function call(path, { method, body, form, raw } = {}) {
  const res = await fetch(BASE + path, {
    method: method ?? (body || form ? "POST" : "GET"),
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: form ?? (body ? JSON.stringify(body) : undefined),
    redirect: "manual",
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  if (raw) return res;
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { text }; }
  return { status: res.status, json, headers: res.headers };
}

const state = await call("/api/auth/state");
if (state.json.needsSetup) {
  const r = await call("/api/auth/register", { body: { name: "Wayan Sudharmika", email: EMAIL, password: PASSWORD } });
  check("register first user -> admin", r.status === 200 && r.json.user.role === "admin");
  cookie = "";
  const again = await call("/api/auth/register", { body: { name: "Other", email: "other@vellum.local", password: "another-password-1" } });
  check("registration closed after first user", again.status === 403);
}
const login = await call("/api/auth/login", { body: { email: EMAIL, password: PASSWORD } });
check("login", login.status === 200 && !!cookie);
const bad = await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: EMAIL, password: "wrong" }) });
check("wrong password rejected", bad.status === 401);
check("API requires auth", (await fetch(BASE + "/api/presentations")).status === 401);

// Settings: bad token surfaces a clear error, good token saves; token never returned.
const badSave = await call("/api/settings/ai", { method: "PUT", body: { model: "mock-luna", baseUrl: MOCK, token: "sk-wrong" } });
check("settings test request surfaces provider error", badSave.status === 422 && /401/.test(badSave.json.error), JSON.stringify(badSave.json.error));
const save = await call("/api/settings/ai", { method: "PUT", body: { model: "mock-luna", baseUrl: MOCK, token: "sk-test-local", capabilities: { reasoningEffort: "none" } } });
check("settings saved after successful test", save.status === 200 && save.json.settings.tokenLast4 === "ocal");
const getS = await call("/api/settings/ai");
check("full token never returned to client", !JSON.stringify(getS.json).includes("sk-test-local") && getS.json.settings.hasToken);

// Design system
const ds = await call("/api/design-systems", { body: { name: "Midnight Editorial", presetIndex: 0 } });
check("create design system", ds.status === 200);
const dsId = ds.json.designSystem.id;

// Presentation from that system (snapshot)
const p = await call("/api/presentations", { body: { title: "Coffee pitch", designSystemId: dsId } });
check("create presentation", p.status === 200 && p.json.presentation.revision === 1);
const pid = p.json.presentation.id;

// Attach a notes file (model reads a slice via tool)
const fd = new FormData();
fd.append("file", new Blob(["Kopi Kintamani notes\n1,200 subscribers, 38% monthly growth, raising $500K seed."], { type: "text/plain" }), "notes.txt");
const f = await call(`/api/presentations/${pid}/files`, { form: fd });
check("attach text file", f.status === 200 && f.json.file.charCount > 10);

// Chat creates slides
const c1 = await call(`/api/presentations/${pid}/chat`, { body: { text: "Create a 9-slide seed pitch for Kopi Kintamani, a Bali coffee roastery raising $500K. Use my notes." } });
check("chat creates slides", c1.status === 200 && c1.json.presentation.document.slides.length >= 8, `slides=${c1.json.presentation?.document?.slides?.length} rev=${c1.json.revision}`);
const revAfterCreate = c1.json.revision;

// Follow-up patch on the viewed chart slide
const c2 = await call(`/api/presentations/${pid}/chat`, { body: { text: "Make this a line chart and change the accent to #3b82f6", activeSlideIds: ["s-revenue"] } });
const rev = c2.json.presentation?.document?.slides?.find((s) => s.id === "s-revenue");
check("follow-up chat patches JSON + tokens", c2.status === 200 && rev?.chart?.type === "area" && c2.json.presentation.designSnapshot.colors.accent === "#3b82f6", `rev=${c2.json.revision}`);
const dsAfter = await call(`/api/design-systems/${dsId}`);
check("design system unchanged by presentation token tweak", dsAfter.json.designSystem.tokens.colors.accent !== "#3b82f6");

// Undo / redo
const u = await call(`/api/presentations/${pid}/undo`, { method: "POST" });
check("undo restores previous revision (no model call)", u.status === 200 && u.json.revisions.current === revAfterCreate && u.json.presentation.document.slides.find((s) => s.id === "s-revenue").chart.type === "bar");
const r2 = await call(`/api/presentations/${pid}/redo`, { method: "POST" });
check("redo", r2.status === 200 && r2.json.presentation.designSnapshot.colors.accent === "#3b82f6");

// Save checkpoint
const sv = await call(`/api/presentations/${pid}/save`, { body: { label: "Before publish" } });
check("save checkpoint revision", sv.status === 200 && sv.json.revisions.current === r2.json.revisions.current + 1);

// Preview requires auth; draft not public
const slug = sv.json.presentation.slug;
check("draft is not public", (await fetch(`${BASE}/p/${slug}`)).status === 404);
check("preview requires auth", (await fetch(`${BASE}/api/presentations/${pid}/preview`)).status === 401);

// Publish
const pub = await call(`/api/presentations/${pid}/publish`, { method: "POST" });
check("publish", pub.status === 200 && pub.json.presentation.status === "public");
const pubRes = await fetch(`${BASE}/p/${slug}`);
const html = await pubRes.text();
check("public URL serves HTML snapshot", pubRes.status === 200 && html.includes("<section class=\"slide"));
check("public response has X-Robots-Tag noindex", /noindex/.test(pubRes.headers.get("x-robots-tag") ?? ""), pubRes.headers.get("x-robots-tag"));
check("published HTML has robots meta", html.includes('name="robots" content="noindex'));
check("published HTML contains no token", !html.includes("sk-test-local"));
check("published HTML has no external CDN refs", !/https?:\/\/(cdn|fonts\.googleapis|unpkg|jsdelivr)/.test(html));
const robots = await fetch(`${BASE}/robots.txt`);
check("robots.txt disallows all", (await robots.text()).includes("Disallow: /") && /noindex/.test(robots.headers.get("x-robots-tag") ?? ""));
const spa = await fetch(`${BASE}/`);
check("studio HTML also has noindex header", /noindex/.test(spa.headers.get("x-robots-tag") ?? ""));
check("no sitemap", (await fetch(`${BASE}/sitemap.xml`)).status === 404);

// Unpublish -> draft not public again
const un = await call(`/api/presentations/${pid}/unpublish`, { method: "POST" });
check("unpublish", un.status === 200 && (await fetch(`${BASE}/p/${slug}`)).status === 404);
if (process.env.E2E_CLEANUP) {
  await call(`/api/presentations/${pid}`, { method: "DELETE" });
  await call(`/api/design-systems/${dsId}`, { method: "DELETE" });
} else {
  await call(`/api/presentations/${pid}/publish`, { method: "POST" }); // leave it published for screenshots
}

console.log(`\n${results.filter((r) => r[0] === "PASS").length}/${results.length} checks passed`);
console.log(JSON.stringify({ presentationId: pid, slug, designSystemId: dsId }));
