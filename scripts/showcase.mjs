// Builds the showcase deck (freeform + fixed layouts) in a LOCAL dev server and publishes it, for screenshots.
//   npm run dev & node scripts/showcase.mjs   ->  prints {slug}
import fs from "node:fs";
const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const EMAIL = process.env.E2E_EMAIL ?? "wayan@vellum.local", PASSWORD = process.env.E2E_PASSWORD ?? "vellum-local-2026";
let cookie = "";
async function call(path, { method, body } = {}) {
  const res = await fetch(BASE + path, { method: method ?? (body ? "POST" : "GET"), headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get("set-cookie"); if (sc) cookie = sc.split(";")[0];
  return { status: res.status, json: await res.json().catch(() => ({})) };
}
if (/neon\.tech|supabase|amazonaws/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run: DATABASE_URL points at a hosted database.");
await call("/api/auth/login", { body: { email: EMAIL, password: PASSWORD } });
const presetIndex = Number(process.env.PRESET ?? 0);
const ds = await call("/api/design-systems", { body: { name: "Showcase " + presetIndex, presetIndex } });
const p = await call("/api/presentations", { body: { title: "Terra Verde", designSystemId: ds.json.designSystem.id } });
const pid = p.json.presentation.id;
const doc = JSON.parse(fs.readFileSync(new URL("./showcase-deck.json", import.meta.url), "utf8"));
const put = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: { schema_version: 2, ...doc } } });
if (put.status !== 200) { console.error("PUT failed:", put.json.error); process.exit(1); }
const pub = await call(`/api/presentations/${pid}/publish`, { method: "POST" });
console.log(JSON.stringify({ slug: pub.json.presentation.slug, id: pid, ds: ds.json.designSystem.id }));
