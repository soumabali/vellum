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
  check("later registrations become regular users", again.status === 200 && again.json.user.role === "user");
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

// ---- Freeform layout ----
const slidesOf = (r) => r.json.presentation?.document?.slides ?? [];
const cf = await call(`/api/presentations/${pid}/chat`, { body: { text: "Add a freeform hero and bento slide after the title", activeSlideIds: ["s-title"] } });
const hero = slidesOf(cf).find((s) => s.id === "s-ff-hero"), bento = slidesOf(cf).find((s) => s.id === "s-ff-bento");
check("chat creates freeform slides", cf.status === 200 && hero?.layout === "freeform" && hero.blocks.length >= 4 && bento?.blocks?.some((b) => b.type === "card"), `status=${cf.status} ${cf.json.error ?? ""}`);
check("schema_version is 2", cf.json.presentation?.document?.schema_version === 2);
const heroIdx = slidesOf(cf).findIndex((s) => s.id === "s-ff-hero");
check("freeform slide inserted after the title slide", heroIdx === 1);
const cu = await call(`/api/presentations/${pid}/chat`, { body: { text: "Make the hero stat bigger", activeSlideIds: ["s-ff-hero"] } });
const hero2 = slidesOf(cu).find((s) => s.id === "s-ff-hero");
check("update_slide replaces freeform blocks", cu.status === 200 && hero2?.background === "gradient" && hero2.blocks.find((b) => b.type === "stat")?.value === "1,800");
const ca = await call(`/api/presentations/${pid}/chat`, { body: { text: "Please add this with an alias layout" } });
const alias = slidesOf(ca).find((s) => s.id === "s-ff-alias");
check("unknown layout alias (bento) is repaired to freeform", ca.status === 200 && alias?.layout === "freeform" && (ca.json.repairs ?? []).some((n) => /bento/.test(n)), JSON.stringify(ca.json.repairs));
const ci = await call(`/api/presentations/${pid}/chat`, { body: { text: "Add an invalid block gallery slide" } });
check("invalid blocks are rejected, model retries with the error and succeeds", ci.status === 200 && !slidesOf(ci).some((s) => s.id === "s-ff-broken") && slidesOf(ci).some((s) => s.id === "s-ff-fixed"), `status=${ci.status} ${ci.json.error ?? ""}`);

const goodDoc = structuredClone(cu.json.presentation.document);
const badType = structuredClone(goodDoc); badType.slides.find((s) => s.id === "s-ff-hero").blocks[2].type = "gallery";
let r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: badType } });
check("PUT rejects unknown block type and lists allowed types", r.status === 400 && /heading, text, list, stat/.test(r.json.error) && /blocks\.2\.type/.test(r.json.error), r.json.error?.slice(0, 160));
const offGrid = structuredClone(goodDoc); Object.assign(offGrid.slides.find((s) => s.id === "s-ff-hero").blocks[2], { col: 10, w: 6 });
r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: offGrid } });
check("PUT clamps a block that runs off the grid", r.status === 200 && (() => { const b = slidesOf(r).find((s) => s.id === "s-ff-hero").blocks[2]; return b.col + b.w - 1 <= 12; })());
const stray = structuredClone(goodDoc); stray.slides.find((s) => s.id === "s-ff-hero").blocks[3].value = "9";
r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: stray } });
check("PUT strips a field the block type does not use instead of rejecting", r.status === 200 && !("value" in slidesOf(r).find((s) => s.id === "s-ff-hero").blocks[3]));
const overlap = structuredClone(goodDoc); overlap.slides.find((s) => s.id === "s-ff-hero").blocks.push({ type: "text", text: "On top", col: 1, row: 3, w: 4, h: 1 });
r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: overlap } });
check("PUT resolves overlapping text blocks instead of rejecting", r.status === 200 && (() => { const bs = slidesOf(r).find((s) => s.id === "s-ff-hero").blocks; const hit = (a, b) => a.col <= b.col + b.w - 1 && b.col <= a.col + a.w - 1 && a.row <= b.row + b.h - 1 && b.row <= a.row + a.h - 1; const tx = bs.filter((b) => !["card", "image", "shape", "divider", "spacer"].includes(b.type)); return tx.every((a, i) => tx.every((b, j) => i >= j || !hit(a, b))); })());
const badLayout = structuredClone(goodDoc); badLayout.slides[0].layout = "carousel";
r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: badLayout } });
check("PUT maps an unknown layout name to the closest layout", r.status === 200 && slidesOf(r)[0].layout === "content");
const v1 = structuredClone(goodDoc); v1.schema_version = 1; v1.slides = v1.slides.filter((s) => s.layout !== "freeform");
r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: v1 } });
check("schema v1 documents are accepted and migrated to v2", r.status === 200 && r.json.presentation.document.schema_version === 2);
r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: goodDoc } }); // restore the freeform deck
check("restored freeform deck", r.status === 200 && slidesOf(r).some((s) => s.layout === "freeform"));
// Variants + backgrounds on fixed layouts
const variant = structuredClone(goodDoc); const tl = variant.slides.find((s) => s.layout === "timeline"); tl.variant = "vertical"; tl.density = "airy";
variant.slides.find((s) => s.id === "s-title").variant = "split"; variant.slides.find((s) => s.id === "s-title").background = "gradient";
r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: variant } });
check("variants/background/density accepted on fixed layouts", r.status === 200);
const badVariant = structuredClone(goodDoc); badVariant.slides.find((s) => s.layout === "timeline").variant = "spiral";
r = await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: badVariant } });
check("PUT ignores a variant the layout does not have", r.status === 200 && slidesOf(r).find((s) => s.layout === "timeline").variant === undefined);
await call(`/api/presentations/${pid}/document`, { method: "PUT", body: { document: variant } });
const prevHtml = await (await call(`/api/presentations/${pid}/preview`, { raw: true })).text();
check("studio preview renders freeform blocks", prevHtml.includes('class="ff"') && prevHtml.includes("fb-card") && prevHtml.includes("fb-stat"));

// Whole-deck regenerate (production bug: overlapping heading/steps, cards too small, unsupported layout, one hopeless slide).
{
  const fixture = JSON.parse((await import("node:fs")).readFileSync(new URL("./fixtures/company-direction-2027.json", import.meta.url), "utf8"));
  const mk = async (title) => {
    const q = await call("/api/presentations", { body: { title, designSystemId: dsId } });
    const id = q.json.presentation.id;
    const put = await call(`/api/presentations/${id}/document`, { method: "PUT", body: { document: fixture } });
    return { id, put };
  };
  const { id: rid, put } = await mk("Company Direction 2027");
  check("fixture deck (8 slides, long Indonesian/English copy) is accepted", put.status === 200 && slidesOf(put).length === 8, `status=${put.status} ${put.json.error ?? ""}`);
  const before = slidesOf(put).map((s) => s.layout).join(",");
  const reg = await call(`/api/presentations/${rid}/chat`, { body: { text: "coba regenerate ulang semuanya, aku kurang suka dengan tampilannya", activeSlideIds: ["s-title"] } });
  const after = slidesOf(reg);
  check("regenerate-all applies (no 'could not produce a valid change')", reg.status === 200 && reg.json.changed === true && after.length === 8, `status=${reg.status} ${reg.json.error ?? ""}`);
  check("all 8 slides were replaced with a new design", reg.json.opCount === 8 && after.filter((s) => s.layout === "freeform").length >= 5 && after.map((s) => s.layout).join(",") !== before, after.map((s) => s.layout).join(","));
  check("content survived: titles and long copy are kept", after.find((s) => s.id === "s-expansion").blocks.some((b) => b.type === "card" && JSON.stringify(b).includes("Geospatial")) && after.find((s) => s.id === "s-fde").blocks.some((b) => b.type === "heading" && /own outcomes/.test(b.text)));
  const fde = after.find((s) => s.id === "s-fde").blocks;
  const hd = fde.find((b) => b.type === "heading"), st = fde.find((b) => b.type === "steps");
  check("heading/steps overlap was resolved", hd.col + hd.w - 1 < st.col || hd.row + hd.h - 1 < st.row, JSON.stringify([hd, st].map((b) => [b.col, b.row, b.w, b.h])));
  check("unsupported layout name was mapped to two_column", after.find((s) => s.id === "s-forces").layout === "two_column");
  check("chat reply is a friendly sentence, not the model's technical note", reg.json.reply === "Redesigned 8 slides." && !/Corrected|unsupported|`/.test(reg.json.reply), reg.json.reply);
  check("technical repair notes are returned separately (collapsible in the UI)", Array.isArray(reg.json.repairs) && reg.json.repairs.length >= 3 && reg.json.retries === 0, JSON.stringify(reg.json.retries));
  const msgs = reg.json.messages ?? [];
  check("stored assistant message holds the friendly text and repair details", msgs.filter((m) => m.role === "assistant").at(-1)?.content === "Redesigned 8 slides." && (msgs.at(-1)?.meta?.repairs ?? []).length >= 3);
  const prev = await (await call(`/api/presentations/${rid}/preview`, { raw: true })).text();
  check("regenerated deck renders", prev.includes('class="ff"') && prev.includes("Geospatial"));

  // One slide stays hopeless after retries: everything else applies, that slide falls back to a simpler layout.
  const h = await mk("Company Direction 2027 (hopeless)");
  const hr = await call(`/api/presentations/${h.id}/chat`, { body: { text: "coba regenerate ulang semuanya, hopeless case", activeSlideIds: [] } });
  const hs = slidesOf(hr);
  check("one hopeless slide does not fail the whole regenerate", hr.status === 200 && hr.json.changed === true && hs.filter((s) => s.layout === "freeform").length >= 4, `status=${hr.status} ${hr.json.error ?? ""}`);
  check("hopeless slide fell back to a fixed layout with its words kept", (() => { const c = hs.find((s) => s.id === "s-closing"); return c && c.layout !== "freeform" && /resilient business/.test(c.title); })(), JSON.stringify(hs.find((s) => s.id === "s-closing")));
  check("retries were attempted and the reply mentions the simpler layout", hr.json.retries === 3 && /simpler layout/.test(hr.json.reply) && hr.json.fallbacks?.includes("simplified"), `${hr.json.retries} ${hr.json.reply}`);

  // One slide fails the first time; the targeted retry fixes only that slide.
  const t2 = await mk("Company Direction 2027 (retry)");
  const rr = await call(`/api/presentations/${t2.id}/chat`, { body: { text: "coba regenerate ulang semuanya, retry case", activeSlideIds: [] } });
  const rs = slidesOf(rr);
  check("targeted retry fixes only the failing slide", rr.status === 200 && rr.json.retries === 1 && rs.find((s) => s.id === "s-closing")?.layout === "closing" && rs.filter((s) => s.layout === "freeform").length >= 4, `retries=${rr.json.retries} ${rr.json.reply}`);
  check("retry used a compact context (fewer input tokens than a full resend)", rr.json.usage.inputTokens < reg.json.usage.inputTokens * 2.2, `${rr.json.usage.inputTokens} vs ${reg.json.usage.inputTokens}`);
  check("no duplicate slides after retry", new Set(rs.map((s) => s.id)).size === rs.length && rs.length === 8);

  // Visual regenerate: arranged slides + infographic blocks, and a typo'd request still means "whole deck".
  const v = await mk("Company Direction 2027 (visual)");
  const vr = await call(`/api/presentations/${v.id}/chat`, { body: { text: "regeneratte ulang semuanya, kasih visual di tiap slide", activeSlideIds: [] } });
  const vs = slidesOf(vr);
  const vblocks = vs.flatMap((s) => s.blocks ?? []);
  check("typo'd whole-deck request applies all 8 slides", vr.status === 200 && vr.json.changed === true && vr.json.opCount === 8 && vs.length === 8, `status=${vr.status} ${vr.json.error ?? ""} ${vr.json.opCount}`);
  check("most slides carry a visual (diagram, meter, icon cards)", vs.filter((s) => (s.blocks ?? []).some((b) => b.type === "diagram" || b.type === "meter" || (b.type === "card" && (b.blocks ?? []).some((k) => k.type === "icon")))).length >= 5, vs.map((s) => s.layout + ":" + (s.blocks ?? []).map((b) => b.type).join("+")).join(" | "));
  check("arranged slides were placed by the engine (all blocks on the grid, no overlaps between text blocks)", vs.filter((s) => s.arrange).length >= 5 && vs.filter((s) => s.arrange).every((s) => s.blocks.every((b) => Number.isInteger(b.col) && b.col + b.w - 1 <= 12 && b.row + b.h - 1 <= 8)));
  check("diagram variants used: pressure, beforeafter, flow, hub", ["pressure", "beforeafter", "flow", "hub"].every((k) => vblocks.some((b) => b.type === "diagram" && b.variant === k)));
  const vprev = await (await call(`/api/presentations/${v.id}/preview`, { raw: true })).text();
  check("visual deck renders SVG/HTML diagrams without scripts", vprev.includes("dg-rad") && vprev.includes("dg-ba") && vprev.includes("dg-flow") && !/NaN|undefined/.test(vprev.slice(vprev.indexOf('class="ff"'))));
  check("auto icons attach to cards that had none (rendered icons in the preview)", (vprev.match(/class="ic/g) ?? []).length >= 12);
}

// Save checkpoint
const revBeforeSave = (await call(`/api/presentations/${pid}`)).json.revisions.current;
const sv = await call(`/api/presentations/${pid}/save`, { body: { label: "Before publish" } });
check("save checkpoint revision", sv.status === 200 && sv.json.revisions.current === revBeforeSave + 1);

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
check("published HTML renders freeform grid + blocks", html.includes('class="ff"') && html.includes("fb-card") && html.includes('data-count="1800"') && html.includes("l-freeform"));
check("published freeform HTML has no external links/scripts", !/<link\b/i.test(html) && !/<script[^>]+src="https?:/i.test(html) && !/(src|href)="https?:\/\//i.test(html) && !/url\((["']?)https?:/i.test(html));
check("published HTML has a no-JS fallback", html.includes("<noscript><style>") && /visibility:visible/.test(html.split("<noscript>")[1] ?? ""));
check("published HTML has reduced-motion rule", html.includes("prefers-reduced-motion: reduce"));
check("model text never reaches the page as raw HTML", !/<script>alert|onerror=/i.test(html));
const robots = await fetch(`${BASE}/robots.txt`);
check("robots.txt disallows all", (await robots.text()).includes("Disallow: /") && /noindex/.test(robots.headers.get("x-robots-tag") ?? ""));
const spa = await fetch(`${BASE}/`);
check("studio HTML also has noindex header", /noindex/.test(spa.headers.get("x-robots-tag") ?? ""));
check("no sitemap", (await fetch(`${BASE}/sitemap.xml`)).status === 404);


// Long outlines (PT-9): the previous 8,000 character cap rejected a ~9,000 character 12-slide brief.
const longOutline = (n = 9500) => {
  let s = "# Engineering Transformation 2027\n## From Traditional Development Team to Business-Driven Engineering Organization\n\n";
  let i = 0;
  while (s.length < n) s += `${++i}. AI is accelerating software development and reducing repetitive engineering work.\n`;
  return s.slice(0, n);
};
const longPrompt = longOutline(9500);
const longDeck = await call("/api/presentations", { body: { title: "Engineering Transformation 2027", designSystemId: dsId } });
const longChat = await call(`/api/presentations/${longDeck.json.presentation.id}/chat`, { body: { text: longPrompt } });
check("9.5k-character outline is accepted on the chat path and generates slides", longChat.status === 200 && (longChat.json.presentation?.document?.slides?.length ?? 0) >= 1, `status=${longChat.status} ${longChat.json.error ?? ""} slides=${longChat.json.presentation?.document?.slides?.length}`);
const stored = (longChat.json.messages ?? []).find((m) => m.role === "user")?.content;
check("chat stores the 9.5k outline in full (no hidden truncation)", stored === longPrompt, `stored=${stored?.length}`);
const over = await call(`/api/presentations/${longDeck.json.presentation.id}/chat`, { body: { text: "x".repeat(50_001) } });
check("over-limit chat is rejected with the actual limit in the error", over.status === 400 && /50001/.test(over.json.error ?? "") && /50000/.test(over.json.error ?? "") && /too long/i.test(over.json.error ?? ""), over.json.error);
const emptyMsg = await call(`/api/presentations/${longDeck.json.presentation.id}/chat`, { body: { text: "   " } });
check("empty chat is rejected as empty, not as too long", emptyMsg.status === 400 && /empty/i.test(emptyMsg.json.error ?? "") && !/too long/i.test(emptyMsg.json.error ?? ""), emptyMsg.json.error);
if (process.env.E2E_CLEANUP) await call(`/api/presentations/${longDeck.json.presentation.id}`, { method: "DELETE" });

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
