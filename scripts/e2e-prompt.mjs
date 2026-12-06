// PT-9: long outlines on the dashboard prompt and studio chat (browser).
//   npm run dev  &  npm run mock:openai  &  node scripts/e2e-prompt.mjs
// Local only. Refuses Neon.
import { withPage } from "/workspace/vellum-notes/cdp.mjs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const MOCK = process.env.MOCK_URL ?? "http://127.0.0.1:8788/v1";
if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run against a Neon database.");
let passed = 0, total = 0;
const check = (name, cond, extra = "") => { total++; if (cond) passed++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra && !cond ? "  " + String(extra).slice(0, 300) : ""}`); if (!cond) process.exitCode = 1; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

class Web {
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
    return { status: res.status, json, text };
  }
}

const longOutline = (n = 9500) => {
  let s = "# Engineering Transformation 2027\n## From Traditional Development Team to Business-Driven Engineering Organization\n\n";
  let i = 0;
  while (s.length < n) s += `${++i}. AI is accelerating software development and reducing repetitive engineering work.\n`;
  return s.slice(0, n);
};
const prompt = longOutline(9500);
const tag = Date.now().toString(36);
const email = `pt9-${tag}@test.local`, PW = "correct-horse-1";
const U = new Web();
check("throwaway user registers", (await U.call("/api/auth/register", { body: { name: "PT-9", email, password: PW } })).status === 200);
await U.call("/api/settings/ai", { method: "PUT", body: { model: "mock-luna", baseUrl: MOCK, token: "sk-test-local", capabilities: { reasoningEffort: "none" } } });
const systems = (await U.call("/api/design-systems")).json.designSystems;
let dsId = systems?.[0]?.id;
if (!dsId) dsId = (await U.call("/api/design-systems", { body: { name: "Paper Studio", presetIndex: 1 } })).json.designSystem.id;

const loginJs = `fetch("/api/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email:${JSON.stringify(email)},password:${JSON.stringify(PW)}})}).then(r=>r.status)`;
const setValue = (sel, value) => `(()=>{const t=document.querySelector(${JSON.stringify(sel)});const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;set.call(t,${JSON.stringify(value)});t.dispatchEvent(new Event("input",{bubbles:true}));return t.value.length})()`;

const waitForPromptDeck = async () => {
  for (let i = 0; i < 40; i++) {
    const rows = (await U.call("/api/presentations")).json.presentations ?? [];
    for (const row of rows) {
      const full = await U.call(`/api/presentations/${row.id}`);
      const user = (full.json.messages ?? []).find((m) => m.role === "user" && m.content === prompt);
      const slides = full.json.presentation?.document?.slides?.length ?? 0;
      if (user && slides >= 1) return { id: row.id, user, slides, status: full.status };
    }
    await wait(500);
  }
  return null;
};

// ---------- dashboard prompt box ----------
await withPage(`${BASE}/api/auth/state`, async (ev, send) => {
  await ev(loginJs);
  await send("Page.navigate", { url: `${BASE}/` }); await wait(2000);
  const n = await ev(setValue('textarea[aria-label="Describe your presentation"]', prompt));
  check("dashboard textarea accepts the 9.5k outline (no client maxLength cut)", n === prompt.length, n);
  const overHint = await ev(`document.querySelector(".char-count") ? document.querySelector(".char-count").textContent : ""`);
  check("character counter stays hidden well below the 50,000 limit", overHint === "");
  await ev(`document.querySelector(".create .primary").click();1`);
  await wait(2500);
  const path = await ev(`location.pathname`);
  check("dashboard Start creating opens the studio", /^\/studio\/[0-9a-f-]{36}$/.test(path), path);
}, { w: 1440, h: 900 });
const dash = await waitForPromptDeck();
check("dashboard path: full 9.5k prompt is sent and generates slides", !!dash && dash.user.content === prompt && dash.slides >= 1, dash ? `slides=${dash.slides} stored=${dash.user.content.length}` : "no deck");

// ---------- studio chat ----------
const blank = await U.call("/api/presentations", { body: { title: "Studio long prompt", designSystemId: dsId } });
const sid = blank.json.presentation.id;
check("blank studio deck created", blank.status === 200 && !!sid);
await withPage(`${BASE}/api/auth/state`, async (ev, send) => {
  await ev(loginJs);
  await send("Page.navigate", { url: `${BASE}/studio/${sid}` }); await wait(2500);
  const n = await ev(setValue('textarea[aria-label="Message to Vellum"]', prompt));
  check("studio chat textarea accepts the 9.5k outline (no client maxLength cut)", n === prompt.length, n);
  await ev(`document.querySelector("form.composer .send, form.composer button.primary").click();1`);
  await wait(2000);
}, { w: 1600, h: 960 });
let chat = null;
for (let i = 0; i < 40; i++) {
  const full = await U.call(`/api/presentations/${sid}`);
  const user = (full.json.messages ?? []).find((m) => m.role === "user");
  const slides = full.json.presentation?.document?.slides?.length ?? 0;
  if (user && slides >= 1) { chat = { user, slides }; break; }
  await wait(500);
}
check("studio chat path: full 9.5k prompt is sent and generates slides", !!chat && chat.user.content === prompt && chat.slides >= 1, chat ? `slides=${chat.slides} stored=${chat.user.content.length}` : "no generation");

// ---------- over-limit copy is not silently truncated, and cannot be sent ----------
const tooLong = prompt + "Y".repeat(50_001 - prompt.length);
await withPage(`${BASE}/api/auth/state`, async (ev, send) => {
  await ev(loginJs);
  await send("Page.navigate", { url: `${BASE}/` }); await wait(2000);
  const n = await ev(setValue('textarea[aria-label="Describe your presentation"]', tooLong));
  check("over-limit paste is kept in the box (not silently truncated)", n === tooLong.length, n);
  const hint = await ev(`document.querySelector(".char-count")?.textContent ?? ""`);
  check("character counter appears near the limit and shows the cap", /50,?000/.test(hint), hint);
  const disabled = await ev(`document.querySelector(".create .primary").disabled`);
  check("Start creating is disabled when over the limit", disabled === true);
}, { w: 1440, h: 900 });

const del = await U.call("/api/auth/delete-account", { body: { password: PW } });
check("throwaway account deleted", del.status === 200, del.text);
console.log(`\n${passed}/${total} passed`);
