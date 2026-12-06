// PT-13: design-system rules in the AI context, usage limits (background allowlist, blocked fills), presets,
// deck consistency check + "fix these", and "apply latest design system version" (owner-only, undoable).
//   npm run dev  &  npm run mock:openai  &  node scripts/e2e-pt13.mjs      (local only: refuses Neon)
import { connect } from "./db.mjs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const MOCK = process.env.MOCK_URL ?? "http://127.0.0.1:8788/v1";
const ADMIN_EMAIL = process.env.E2E_EMAIL ?? "wayan@vellum.local";
const ADMIN_PASSWORD = process.env.E2E_PASSWORD ?? "vellum-local-2026";
let passed = 0, total = 0;
const check = (name, cond, extra = "") => { total++; if (cond) passed++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra && !cond ? "  " + String(extra).slice(0, 400) : ""}`); if (!cond) process.exitCode = 1; };

const sql = connect();
if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run against a Neon database.");
await sql`delete from rate_limits`;

class Client {
  constructor() { this.jar = new Map(); }
  get cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  store(res) {
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [pair, ...attrs] = sc.split(";"); const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
      if (!v || attrs.some((a) => /max-age=0\b/i.test(a))) this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async call(path, { method, body } = {}) {
    const res = await fetch(BASE + path, { redirect: "manual", method: method ?? (body ? "POST" : "GET"), headers: { ...(this.jar.size ? { cookie: this.cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    this.store(res);
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = { text }; }
    return { status: res.status, json };
  }
}
const mockRequests = async () => (await (await fetch(MOCK.replace(/\/v1$/, "") + "/__requests")).json()).requests;
const lastChatRequest = async () => (await mockRequests()).reverse().find((r) => r.messages.some((m) => /<request>/.test(m.text)));
const sysText = (req) => req.messages.filter((m) => m.role === "system" || m.role === "developer").map((m) => m.text).join("\n");
const userText = (req) => req.messages.filter((m) => m.role === "user").map((m) => m.text).join("\n");

const tag = Date.now().toString(36);
const PW = "correct-horse-1";
const A = new Client(), B = new Client(), admin = new Client();
await A.call("/api/auth/register", { body: { name: "Pt13 A", email: `pt13a-${tag}@test.local`, password: PW } });
await B.call("/api/auth/register", { body: { name: "Pt13 B", email: `pt13b-${tag}@test.local`, password: PW } });
const idA = (await sql`select id from users where email = ${`pt13a-${tag}@test.local`}`)[0].id;
for (const u of [A, B]) await u.call("/api/settings/ai", { method: "PUT", body: { model: "mock-luna", baseUrl: MOCK, token: "sk-test-local", capabilities: { reasoningEffort: "none" } } });
const presets = (await A.call("/api/design-systems/presets")).json.presets;
const base = presets[0].tokens;

// ---------- 1. design system WITHOUT the new fields: unchanged behaviour ----------
let r = await A.call("/api/design-systems", { body: { name: "Plain", presetIndex: 0 } });
const plainId = r.json.designSystem.id;
check("plain design system has no usage/presets", !("usage" in r.json.designSystem.tokens) && !("presets" in r.json.designSystem.tokens));
r = await A.call("/api/presentations", { body: { title: "Plain deck", designSystemId: plainId } });
const plainDeck = r.json.presentation.id;
r = await A.call(`/api/presentations/${plainDeck}/chat`, { body: { text: "Create the transformation deck" } });
check("mock builds the 13-slide Timedoor-like deck", r.status === 200 && r.json.presentation?.document?.slides?.length === 13, JSON.stringify(r.json).slice(0, 300));
let req = await lastChatRequest();
check("no rules and no usage → no <design_system> block in the AI request", req && !/<design_system name=/.test(sysText(req) + userText(req)));
check("AI request still carries the house style + the new 'Design system first' section", /# Design system first/.test(sysText(req)));
const plainDoc = r.json.presentation.document;
check("without limits the model's backgrounds are kept as written (aurora/gradient/dots)", ["aurora", "gradient", "dots"].every((b) => plainDoc.slides.some((s) => s.background === b)));
r = await A.call(`/api/presentations/${plainDeck}/consistency`);
const rep = r.json.consistency;
const codes = new Set(rep.issues.map((i) => i.code));
check("consistency endpoint flags the Timedoor-like deck", r.status === 200 && ["accent-overuse", "layout-repeat", "background-variety", "equal-cards"].every((c) => codes.has(c)), JSON.stringify([...codes]));
check("issues carry slide numbers (comparison repeated on 3 and 9; 6 equal cards on 10)", rep.issues.find((i) => i.code === "layout-repeat")?.slides.join() === "3,9" && rep.issues.find((i) => i.code === "equal-cards")?.slides.join() === "10");
r = await A.call(`/api/presentations/${plainDeck}`);
check("deck payload includes the report and design version info", r.json.presentation.consistency?.warnings === rep.warnings && r.json.presentation.design?.version === 1 && r.json.presentation.design?.newer === false, JSON.stringify(r.json.presentation.design));
check("consistency is owner-only", (await B.call(`/api/presentations/${plainDeck}/consistency`)).status === 404);

// ---------- 2. Fix these ----------
const warnBefore = rep.warnings;
r = await A.call(`/api/presentations/${plainDeck}/chat`, { body: { text: "Fix these design check issues with the smallest changes", fixConsistency: true } });
req = await lastChatRequest();
check("fixConsistency sends the report to the AI", r.status === 200 && /<consistency_report>/.test(userText(req)) && /\(slides 3, 9\)/.test(userText(req)), r.status);
r = await A.call(`/api/presentations/${plainDeck}/consistency`);
check("after 'Fix these' the warnings go down", r.json.consistency.warnings < warnBefore, `${warnBefore} -> ${r.json.consistency.warnings}`);
r = await A.call(`/api/presentations/${plainDeck}/chat`, { body: { text: "Make slide 2 say hello", activeSlideIds: [plainDoc.slides[1].id] } });
req = await lastChatRequest();
check("a regular edit has no <consistency_report>", !/<consistency_report>/.test(userText(req)));

// ---------- 3. design system WITH rules + usage + presets ----------
const limited = { ...base, usage: { backgrounds: ["default", "surface", "inverse"], backgroundLimits: { inverse: 1 }, blockedCardFills: ["accent"], maxAccentFills: 1 }, presets: { comparison: { variant: "cards" }, callout: { variant: "outline", tone: "accent" } } };
r = await A.call("/api/design-systems", { body: { name: "Limited", tokens: limited } });
check("create design system with usage + presets", r.status === 200 && r.json.designSystem.tokens.usage?.backgrounds?.length === 3, JSON.stringify(r.json).slice(0, 200));
const limId = r.json.designSystem.id;
const rules = { do: ["Keep one green highlight per slide"], dont: ["Never use gradient or aurora backgrounds"], layout: ["Left-aligned headlines"], components: [{ name: "KPI card", description: "Outline card, big number" }] };
await sql`update design_systems set rules = ${sql.json(rules)} where id = ${limId}`;
await sql`update design_system_versions set rules = ${sql.json(rules)} where design_system_id = ${limId} and version = 1`;
r = await A.call("/api/presentations", { body: { title: "Limited deck", designSystemId: limId } });
const limDeck = r.json.presentation.id;
r = await A.call(`/api/presentations/${limDeck}/chat`, { body: { text: "Create the transformation deck" } });
req = await lastChatRequest();
const sys = sysText(req);
check("rules appear in the AI request (<design_system> system message)", /<design_system/.test(sys) && sys.includes("Keep one green highlight per slide") && sys.includes("Never use gradient or aurora") && sys.includes("KPI card"), sys.slice(-600));
check("the design-system block says it overrides the house style and lists enforced limits", /override/i.test(sys) && /default, surface, inverse/.test(sys));
const limDoc = r.json.presentation.document;
const allowed = new Set(["default", "surface", "inverse"]);
const badBg = limDoc.slides.filter((s) => s.background && !allowed.has(s.background)).map((s) => s.background);
check("allowlist: no disallowed background survives in the stored deck", r.status === 200 && limDoc.slides.length === 13 && badBg.length === 0, badBg.join(","));
const solid = [];
const walk = (bs = []) => bs.forEach((b) => { if (b.type === "card" && b.tone === "accent" && (b.variant === "solid" || b.variant === "flat")) solid.push(b); walk(b.blocks); });
limDoc.slides.forEach((s) => walk(s.blocks));
check("blocked accent fills: no solid accent cards stored", solid.length === 0, solid.length);
r = await A.call(`/api/presentations/${limDeck}/consistency`);
check("report is measured against the design system's limits", r.json.consistency.constrained === true && !r.json.consistency.issues.some((i) => i.code === "background-not-allowed" && i.level === "warning"));
// the rendered deck (publish HTML) never uses a disallowed background either
r = await A.call(`/api/presentations/${limDeck}/export/html`);
const html = r.json.text ?? "";
const bgs = [...html.matchAll(/<section class="slide [^"]*?\bbg-([a-z]+)/g)].map((m) => m[1]);
check("rendered HTML: only allowed backgrounds, inverse at most once", r.status === 200 && bgs.length === 13 && bgs.every((b) => allowed.has(b)) && bgs.filter((b) => b === "inverse").length <= 1, bgs.join(" "));
// a model edit that asks for aurora is normalized
r = await A.call(`/api/presentations/${limDeck}/chat`, { body: { text: "Add a freeform hero and bento slide after the title", activeSlideIds: [limDoc.slides[0].id] } });
const afterHero = (await A.call(`/api/presentations/${limDeck}`)).json.presentation.document;
check("later chat edits are normalized too (model asked for aurora + solid accent)", afterHero.slides.every((s) => !s.background || allowed.has(s.background)));

// ---------- 4. apply latest design system version ----------
r = await A.call(`/api/design-systems/${limId}`, { method: "PUT", body: { tokens: { ...limited, colors: { ...limited.colors, accent: "#22aa55" } } } });
check("saving the design system creates v2", r.status === 200 && r.json.designSystem.activeVersion === 2);
r = await A.call(`/api/presentations/${limDeck}`);
let d = r.json.presentation.design;
check("deck shows 'newer version available' (v1 → v2)", d.version === 1 && d.activeVersion === 2 && d.newer === true && d.available === true, JSON.stringify(d));
const accentBefore = r.json.presentation.designSnapshot.colors.accent;
const revBefore = r.json.revisions.current;
check("other users cannot apply", (await B.call(`/api/presentations/${limDeck}/apply-design`, { method: "POST" })).status === 404);
r = await admin.call("/api/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
if (r.status === 200) {
  await admin.call(`/api/admin/users/${idA}/impersonate`, { method: "POST" });
  check("impersonation (read-only) cannot apply", (await admin.call(`/api/presentations/${limDeck}/apply-design`, { method: "POST" })).status === 403);
  await admin.call("/api/auth/stop-impersonating", { method: "POST" });
} else check("admin login for the impersonation check", false, r.status);
r = await A.call(`/api/presentations/${limDeck}/apply-design`, { method: "POST" });
check("owner applies v2: snapshot updated, version 2, no longer 'newer'", r.status === 200 && r.json.applied?.version === 2 && r.json.applied.previousVersion === 1 && r.json.presentation.designSnapshot.colors.accent === "#22aa55" && r.json.presentation.design.newer === false && r.json.presentation.design.version === 2, JSON.stringify(r.json.applied ?? r.json));
check("content unchanged by apply", JSON.stringify(r.json.presentation.document.slides) === JSON.stringify(afterHero.slides));
check("apply is a new revision", r.json.revisions.current === revBefore + 1);
check("applying again is rejected (already latest)", (await A.call(`/api/presentations/${limDeck}/apply-design`, { method: "POST" })).status === 409);
r = await A.call(`/api/presentations/${limDeck}/undo`, { method: "POST" });
r = await A.call(`/api/presentations/${limDeck}`);
check("undo restores the previous snapshot and version", r.json.presentation.designSnapshot.colors.accent === accentBefore && r.json.presentation.design.version === 1 && r.json.presentation.design.newer === true, JSON.stringify(r.json.presentation.design));
await A.call(`/api/presentations/${limDeck}/redo`, { method: "POST" });
r = await A.call(`/api/presentations/${limDeck}`);
check("redo re-applies v2", r.json.presentation.design.version === 2 && r.json.presentation.designSnapshot.colors.accent === "#22aa55");
// v2 rules reach the AI after apply
await sql`update design_system_versions set rules = ${sql.json({ ...rules, do: ["V2 rule: one highlight"] })} where design_system_id = ${limId} and version = 2`;
await A.call(`/api/presentations/${limDeck}/chat`, { body: { text: "Make slide 2 say hello", activeSlideIds: [afterHero.slides[1].id] } });
req = await lastChatRequest();
check("rules come from the deck's version (v2 after apply)", sysText(req).includes("V2 rule: one highlight") && !sysText(req).includes("Keep one green highlight"));

// ---------- 5. decks made before PT-13 (design_version null) ----------
await sql`update presentations set design_version = null where id = ${plainDeck}`;
r = await A.call(`/api/presentations/${plainDeck}`);
check("old decks infer their version from creation time", r.json.presentation.design.inferred === true && r.json.presentation.design.version === 1, JSON.stringify(r.json.presentation.design));
r = await A.call(`/api/presentations/${plainDeck}/duplicate`, { method: "POST" });
const dup = r.json.presentation?.id;
check("duplicate keeps the design version", !!dup && (await sql`select design_version from presentations where id = ${dup}`)[0].design_version === 1);

// cleanup
await A.call("/api/auth/delete-account", { body: { password: PW } });
await B.call("/api/auth/delete-account", { body: { password: PW } });
await sql`delete from rate_limits`;
await sql.end();
console.log(`\n${passed}/${total} passed`);
