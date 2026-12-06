// Browser checks for the PT-7 UI (local dev only; needs google-chrome and seeded users/decks).
//   npm run dev & npm run mock:openai & node scripts/ui-check.mjs <email> <password> <deckId>
import { spawn } from "node:child_process";
const B = process.env.VELLUM_URL ?? "http://127.0.0.1:8787";
if (!/^http:\/\/(127\.0\.0\.1|localhost)/.test(B)) { console.error("ui-check runs against local dev only"); process.exit(2); }
const [EMAIL, PW, DECK] = process.argv.slice(2);
let failed = 0;
const check = (n, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${extra ? "  " + extra : ""}`); if (!ok) failed++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function browser() {
  const port = 9800 + Math.floor(Math.random() * 150);
  const ch = spawn("google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", `--remote-debugging-port=${port}`, "about:blank"], { stdio: "ignore" });
  let tabs; for (let i = 0; i < 60; i++) { try { tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (tabs.length) break; } catch {} await wait(100); }
  const ws = new WebSocket(tabs.find((t) => t.type === "page").webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } };
  const send = (method, params = {}) => new Promise((res) => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expr) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300)); return r.result?.result?.value; };
  const size = (w, h, dpr = 1) => send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dpr, mobile: false });
  const scheme = (v) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: v }] });
  const go = async (path, ms = 2200) => { await send("Page.navigate", { url: B + path }); await wait(ms); };
  const key = async (k, extra = {}) => { const base = { key: k, code: k, windowsVirtualKeyCode: { Escape: 27, Enter: 13, Tab: 9 }[k] ?? 0, ...extra }; await send("Input.dispatchKeyEvent", { type: "keyDown", ...base }); await send("Input.dispatchKeyEvent", { type: "keyUp", ...base }); };
  const pixel = async (x, y) => { const r = await send("Page.captureScreenshot", { format: "png", clip: { x, y, width: 1, height: 1, scale: 1 } }); return r.result.data; };
  await send("Page.enable");
  return { send, ev, size, scheme, go, key, pixel, close: () => { ws.close(); ch.kill("SIGKILL"); } };
}

const b = await browser();
try {
  await b.size(1440, 900);
  await b.send("Page.addScriptToEvaluateOnNewDocument", { source: `document.addEventListener("DOMContentLoaded",()=>{window.__themeAtDCL=document.documentElement.dataset.theme;window.__cssAtDCL=document.styleSheets.length})` });
  await b.go("/api/auth/state", 600);
  await b.ev(`fetch("/api/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email:${JSON.stringify(EMAIL)},password:${JSON.stringify(PW)}})}).then(r=>r.status)`);

  await b.ev(`fetch("/api/settings/theme",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({theme:"system"})}).then(r=>r.status)`);
  // Theme: persistence, System follows the OS, explicit choice ignores it, set before first paint.
  await b.scheme("dark"); await b.ev(`localStorage.removeItem("vellum-theme");1`); await b.go("/");
  check("default theme is System (follows OS = dark)", (await b.ev(`document.documentElement.dataset.theme`)) === "dark");
  await b.scheme("light"); await wait(300);
  check("System preference updates live when the OS switches", (await b.ev(`document.documentElement.dataset.theme`)) === "light");
  await b.ev(`(()=>{const s=document.querySelector(".theme-select select");s.value="dark";s.dispatchEvent(new Event("change",{bubbles:true}));return 1})()`); await wait(200);
  await b.go("/");
  check("explicit Dark persists across reload", (await b.ev(`document.documentElement.dataset.theme + "/" + localStorage.getItem("vellum-theme")`)) === "dark/dark");
  check("theme attribute is already set at DOMContentLoaded (no flash)", (await b.ev(`window.__themeAtDCL`)) === "dark");
  await b.scheme("light"); await wait(300);
  check("OS change does not override an explicit choice", (await b.ev(`document.documentElement.dataset.theme`)) === "dark");

  // Responsive: no horizontal page overflow; mobile single panel.
  for (const [w, h, dpr] of [[360, 780, 1], [768, 1024, 1], [1024, 768, 1], [1440, 900, 1], [1920, 1080, 1], [720, 450, 2]]) {
    await b.size(w, h, dpr);
    for (const path of ["/", `/studio/${DECK}`, "/settings", "/settings/general", "/settings/ai", "/settings/mcp", "/design-systems"]) {
      await b.go(path, 1500);
      const [sw, iw] = await b.ev(`[document.documentElement.scrollWidth, innerWidth]`);
      if (sw > iw) check(`no horizontal overflow ${path} @${w}px${dpr > 1 ? " (200% zoom of 1440)" : ""}`, false, `${sw}>${iw}`);
    }
    if (w < 1024) {
      await b.go(`/studio/${DECK}`, 1800);
      const disp = () => b.ev(`[".outline",".stage",".chat"].map(q=>getComputedStyle(document.querySelector(q)).display!=="none"?1:0).join("")`);
      check(`studio shows one panel at a time @${w}px (chat first)`, (await disp()) === "001", await disp());
      const tab = async (name) => { await b.ev(`[...document.querySelectorAll('.mobile-tabs [role=tab]')].find(x=>x.textContent.trim()==="${name}").click();1`); await wait(250); return disp(); };
      check(`mobile switcher: Outline / Preview / Chat @${w}px`, (await tab("Outline")) === "100" && (await tab("Preview")) === "010" && (await tab("Chat")) === "001");
      const t = await b.ev(`(()=>{const i=document.querySelector(".deck-title");return [i.scrollWidth,i.clientWidth,i.getBoundingClientRect().width,innerWidth]})()`);
      check(`mobile studio title is not truncated @${w}px`, t[0] <= t[1] + 1 && t[2] > t[3] * 0.8, t.join("/"));
    }
  }
  check("no horizontal overflow at 360/768/1024/1440/1920 and 200% zoom (dashboard, studio, settings sub menus, design systems)", true);

  // Studio: split layout, generated preview unaffected by theme, draft survives navigation, Shift+Enter, Escape closes dialog.
  await b.size(1600, 960);
  for (const t of ["dark", "light"]) { await b.ev(`localStorage.setItem("vellum-theme","${t}");localStorage.removeItem("vellum-pref:studio-chat-px");1`); await b.go(`/studio/${DECK}`, 3500); }
  const rect = await b.ev(`(()=>{const r=document.querySelector(".stage iframe").getBoundingClientRect();return [Math.round(r.x+r.width*0.05),Math.round(r.y+r.height*0.5)]})()`);
  await b.ev(`localStorage.setItem("vellum-theme","dark");1`); await b.go(`/studio/${DECK}`, 3500); const pxDark = await b.pixel(...rect);
  await b.ev(`localStorage.setItem("vellum-theme","light");1`); await b.go(`/studio/${DECK}`, 3500); const pxLight = await b.pixel(...rect);
  check("deck preview renders identically in Dark and Light app themes", pxDark === pxLight);
  const layout = await b.ev(`["outline","stage","chat"].map(c=>document.querySelector("."+c).getBoundingClientRect().width)`);
  const xs = await b.ev(`["outline","stage","chat"].map(c=>Math.round(document.querySelector("."+c).getBoundingClientRect().left))`);
  check("studio layout: outline ~230px | stage | chat ~400px, in that order", Math.abs(layout[0] - 230) < 3 && Math.abs(layout[2] - 400) < 3 && layout[1] > 700 && xs[0] < xs[1] && xs[1] < xs[2], layout.map(Math.round).join("/") + " @" + xs.join(","));
  check("outline replaces the thumbnail strip and lists every slide", await b.ev(`!document.querySelector(".thumbs") && document.querySelectorAll(".outline-item").length === Number(document.querySelector(".stage-bar .count")?.textContent.split("/")[1] ?? "0")`));
  await b.ev(`document.querySelectorAll(".outline-item")[2].click();1`); await wait(500);
  check("clicking an outline item moves the preview to that slide", await b.ev(`document.querySelectorAll(".outline-item")[2].getAttribute("aria-current")==="true" && document.querySelector(".stage-bar .count").textContent.trim().startsWith("3 ")`));
  await b.ev(`(()=>{const d=document.querySelector(".divider");d.focus();return 1})()`);
  await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 });
  await wait(200);
  const after = await b.ev(`document.querySelector(".chat").getBoundingClientRect().width`);
  check("divider resizes the chat width with the keyboard (Left grows)", after > layout[2], `${Math.round(layout[2])} -> ${Math.round(after)}`);
  check("chat width is remembered and exposed to assistive tech", (await b.ev(`localStorage.getItem("vellum-pref:studio-chat-px")`)) === String(Math.round(after)) && (await b.ev(`document.querySelector(".divider").getAttribute("aria-valuenow")`)) === String(Math.round(after)));
  await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Home", code: "Home", windowsVirtualKeyCode: 36 }); await wait(150);
  check("Home = minimum chat width (320px)", Math.abs((await b.ev(`document.querySelector(".chat").getBoundingClientRect().width`)) - 320) < 2);
  await b.ev(`(()=>{const r=document.querySelector(".divider").getBoundingClientRect();window.__dx=r.x+r.width/2;window.__dy=r.y+200;return 1})()`);
  const dx = await b.ev(`window.__dx`), dy = await b.ev(`window.__dy`);
  // Synthetic pointer events (CDP mouse input is unreliable in headless Chrome with pointer capture).
  await b.ev(`(()=>{const d=document.querySelector(".divider");const o=(type,x)=>({bubbles:true,cancelable:true,pointerId:7,pointerType:"mouse",isPrimary:true,button:0,buttons:type==="pointerup"?0:1,clientX:x,clientY:${dy}});
    d.dispatchEvent(new PointerEvent("pointerdown",o("pointerdown",${dx})));
    for(const k of [5,40,100,200]) window.dispatchEvent(new PointerEvent("pointermove",o("pointermove",${dx}-k)));
    window.dispatchEvent(new PointerEvent("pointerup",o("pointerup",${dx}-200)));return 1})()`); await wait(400);
  const dragged = await b.ev(`document.querySelector(".chat").getBoundingClientRect().width`);
  check("divider can be dragged with the pointer", Math.abs(dragged - 520) < 6, `${dragged} (down at ${Math.round(dx)})`);
  await b.ev(`localStorage.removeItem("vellum-pref:studio-chat-px");1`);
  await b.go(`/studio/${DECK}`, 2500);
  await b.ev(`(()=>{const t=document.querySelector(".composer textarea");t.focus();return 1})()`);
  await b.send("Input.insertText", { text: "line one" });
  await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8, text: "\r" }); await b.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers: 8 });
  await b.send("Input.insertText", { text: "line two" });
  const val = await b.ev(`document.querySelector(".composer textarea").value`);
  check("Shift+Enter inserts a newline (does not send)", val === "line one\nline two", JSON.stringify(val));
  await b.ev(`document.querySelector('a[aria-label="Back to presentations"]').click();1`); await wait(1200);
  await b.go(`/studio/${DECK}`, 3000);
  check("unsent chat draft survives navigation and reload", (await b.ev(`document.querySelector(".composer textarea").value`)) === "line one\nline two");
  await b.ev(`(()=>{const t=document.querySelector(".composer textarea");const s=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;s.call(t,"");t.dispatchEvent(new Event("input",{bubbles:true}));return 1})()`);
  await b.ev(`(()=>{const s=[...document.querySelectorAll(".studio-top button")].find(x=>x.getAttribute("aria-label")==="Share");s.focus();s.click();return 1})()`); await wait(400);
  check("Share dialog opens as a modal", await b.ev(`!!document.querySelector("dialog.dialog[open]")`));
  await b.key("Escape"); await wait(300);
  check("Escape closes the dialog and focus returns to Share", await b.ev(`!document.querySelector("dialog[open]") && document.activeElement?.getAttribute("aria-label")==="Share"`));
  const names = await b.ev(`[...document.querySelectorAll("button,a,[role=separator]")].filter(e=>e.offsetParent!==null&&!(e.getAttribute("aria-label")||e.textContent.trim()||e.title)).length`);
  check("every visible studio control has an accessible name", names === 0, `${names} unnamed`);
  const focusStyle = await b.ev(`(()=>{const x=document.querySelector(".studio-top a");x.focus();const st=getComputedStyle(x);return st.outlineStyle+" "+st.outlineWidth})()`);
  check("visible focus ring (2px) on keyboard focus", /solid 2px/.test(focusStyle), focusStyle);

  // ---- follow-up: menus, kit dialogs instead of confirm(), server theme, always-dark public pages, exports ----
  await b.size(1440, 900);
  await b.ev(`window.__native=0;window.confirm=()=>{window.__native++;return true};1`);
  const clickMenu = (label) => b.ev(`(()=>{const m=document.querySelector('.studio-top [aria-label="More actions"]');m.click();return 1})()`).then(() => wait(200));
  await clickMenu();
  const items = await b.ev(`[...document.querySelectorAll('.menu [role=menuitem]')].filter(x=>x.offsetParent!==null).map(x=>x.textContent.trim())`);
  check("studio menu has Duplicate, Export HTML, Export PDF and Delete", ["Duplicate", "Export HTML (works offline)", "Export PDF (opens print view)", "Delete"].every((x) => items.includes(x)), items.join("|"));
  await b.key("Escape"); await wait(200);
  check("Escape closes the menu and returns focus to its button", await b.ev(`!document.querySelector(".menu") && document.activeElement?.getAttribute("aria-label")==="More actions"`));
  await clickMenu();
  await b.ev(`[...document.querySelectorAll('.menu [role=menuitem]')].find(x=>x.textContent.trim()==="Delete").click();1`); await wait(400);
  check("Move to Trash asks with the kit dialog (no native confirm)", await b.ev(`!!document.querySelector("dialog.dialog[open]") && /Move to Trash\?/.test(document.querySelector("dialog[open]").textContent) && window.__native===0`));
  check("Cancel is focused first in the confirm dialog", await b.ev(`document.activeElement?.textContent.trim()==="Cancel"`));
  await b.key("Escape"); await wait(300);
  check("Escape cancels: nothing was trashed", await b.ev(`!document.querySelector("dialog[open]")`) && (await b.ev(`fetch("/api/presentations/${DECK}").then(r=>r.json()).then(j=>j.presentation.status)`)) !== "deleted");

  // Server-stored theme: syncs on change, loads on a "new device" (empty localStorage), localStorage is only the pre-paint fallback.
  await b.go("/settings", 1800);
  await b.ev(`(()=>{const s=document.querySelector(".theme-select select")||document.querySelector('input[type=radio][value="light"]');if(s.tagName==="SELECT"){s.value="light";s.dispatchEvent(new Event("change",{bubbles:true}))}else{s.click()}return 1})()`); await wait(700);
  check("choosing a theme saves it on the account", (await b.ev(`fetch("/api/auth/state").then(r=>r.json()).then(j=>j.user.theme)`)) === "light");
  await b.ev(`localStorage.removeItem("vellum-theme");1`); await b.go("/", 2500);
  check("a fresh device (no localStorage) picks up the account theme after sign-in", (await b.ev(`document.documentElement.dataset.theme`)) === "light");
  await b.ev(`fetch("/api/settings/theme",{method:"PUT",headers:{"content-type":"application/json"},body:JSON.stringify({theme:"dark"})}).then(r=>r.status)`);
  await b.ev(`localStorage.setItem("vellum-theme","light");1`); await b.go("/", 2500);
  check("account theme wins over a stale local value; local value is only the pre-paint fallback", (await b.ev(`document.documentElement.dataset.theme + "/" + localStorage.getItem("vellum-theme")`)) === "dark/dark");

  // Settings sub menus: each section has its own URL; /settings and /settings#mcp keep working.
  await b.size(1440, 900);
  await b.go("/settings", 1800);
  check("/settings redirects to /settings/general", (await b.ev(`location.pathname`)) === "/settings/general");
  check("General shows Appearance and Account", await b.ev(`!!document.getElementById("ap-h") && !!document.getElementById("acct-h") && !!document.querySelector('[aria-label="Theme"]')`));
  const nav = await b.ev(`[...document.querySelectorAll(".settings-nav a")].map((a)=>({href:a.getAttribute("href"),cur:a.getAttribute("aria-current"),label:a.querySelector(".label")?.textContent.trim()}))`);
  check("settings sub-nav lists General, AI provider and MCP", nav.map((x)=>x.label).join("|") === "General|AI provider|MCP", JSON.stringify(nav));
  check("General is aria-current on /settings/general", nav.find((x)=>x.href==="/settings/general")?.cur === "page");
  await b.go("/settings/ai", 1800);
  check("AI provider page shows the token form", await b.ev(`!!document.getElementById("ai-h") && !!document.querySelector('form[aria-labelledby="ai-h"] input[type=password]')`));
  check("AI provider is aria-current on /settings/ai", (await b.ev(`document.querySelector('.settings-nav a[href="/settings/ai"]')?.getAttribute("aria-current")`)) === "page");
  await b.go("/settings/mcp", 1800);
  check("MCP page shows Connected apps and the server URL", await b.ev(`!!document.getElementById("mcp-h") && !!document.getElementById("mcp-url")`));
  check("MCP is aria-current on /settings/mcp", (await b.ev(`document.querySelector('.settings-nav a[href="/settings/mcp"]')?.getAttribute("aria-current")`)) === "page");
  await b.go("/settings#mcp", 2000);
  check("/settings#mcp redirects to /settings/mcp", (await b.ev(`location.pathname`)) === "/settings/mcp");
  // Keyboard: sub-nav links are in tab order and Enter activates them.
  await b.size(1440, 900);
  await b.go("/settings/general", 1500);
  await b.ev(`document.querySelector('.settings-nav a[href="/settings/ai"]').focus();1`);
  await b.key("Enter"); await wait(800);
  check("keyboard: Enter on AI provider nav opens /settings/ai", (await b.ev(`location.pathname`)) === "/settings/ai");
  await b.size(360, 780);
  await b.go("/settings/general", 1500);
  const mobileNav = await b.ev(`(()=>{const n=document.querySelector(".settings-nav");const cs=getComputedStyle(n);return {dir:cs.flexDirection,hints:[...n.querySelectorAll(".hint")].every((h)=>getComputedStyle(h).display==="none"),overflow:document.documentElement.scrollWidth<=innerWidth}})()`);
  check("mobile settings sub-nav is a horizontal tab row without hints or overflow", mobileNav.dir === "row" && mobileNav.hints && mobileNav.overflow, JSON.stringify(mobileNav));
  await b.size(1440, 900);

  // Dashboard card menu.
  await b.go("/", 2200);
  await b.ev(`document.querySelector(".deck-menu > button").click();1`); await wait(300);
  const card = await b.ev(`[...document.querySelectorAll(".deck-menu .menu [role=menuitem]")].map(x=>x.textContent.trim())`);
  check("dashboard card menu offers Duplicate, Export and Delete", card.includes("Duplicate") && card.some((x) => /Export HTML/.test(x)) && card.includes("Delete"), card.join("|"));
  await b.key("Escape");
  await b.go("/design-systems", 1800);
  await b.ev(`window.__native=0;window.confirm=()=>{window.__native++;return true};1`);
  await b.ev(`document.querySelector(".deck-wrap .deck-menu > button")?.click();1`); await wait(300);
  const dsMenu = await b.ev(`[...document.querySelectorAll(".deck-menu .menu [role=menuitem]")].filter(x=>x.offsetParent!==null).map(x=>x.textContent.trim())`);
  check("design system card menu offers Delete to the owner", dsMenu.includes("Delete"), (dsMenu || []).join("|"));
  await b.ev(`[...document.querySelectorAll('.deck-menu .menu [role=menuitem]')].filter(x=>x.offsetParent!==null).find(x=>x.textContent.trim()==="Delete")?.click();1`); await wait(600);
  check("design system Delete asks with the kit dialog (no native confirm)", await b.ev(`!!document.querySelector("dialog.dialog[open]") && /Delete this design system\?/.test(document.querySelector("dialog[open]")?.textContent ?? "") && window.__native===0`));
  await b.key("Escape"); await wait(200);

  await b.go("/admin", 2000);
  await b.ev(`window.__native=0;window.confirm=()=>{window.__native++;return true};1`);
  await b.ev(`document.querySelector(".admin-table .actions [aria-haspopup=menu]")?.click();1`); await wait(300);
  const adminMenu = await b.ev(`[...document.querySelectorAll(".menu [role=menuitem]")].filter(x=>x.offsetParent!==null).map(x=>x.textContent.trim())`);
  check("admin user row menu offers Delete account for a non-admin", adminMenu.includes("Delete account"), (adminMenu || []).join("|"));
  await b.ev(`[...document.querySelectorAll('.menu [role=menuitem]')].filter(x=>x.offsetParent!==null).find(x=>x.textContent.trim()==="Delete account")?.click();1`); await wait(600);
  const dlg = await b.ev(`(()=>{const d=document.querySelector("dialog.dialog[open]"); if(!d) return null; const btn=[...d.querySelectorAll("button")].find(x=>x.textContent.trim()==="Delete account"); return {title:d.querySelector("h2")?.textContent, hasEmail:!!d.querySelector("input"), disabled:!!btn?.disabled, native:window.__native};})()`);
  check("admin Delete account asks with a kit danger dialog that requires the email", !!dlg && /Delete this account\?/.test(dlg.title) && dlg.hasEmail && dlg.disabled && dlg.native===0, JSON.stringify(dlg));
  await b.key("Escape"); await wait(200);
  const dupId = await b.ev(`fetch("/api/presentations/${DECK}/duplicate",{method:"POST"}).then(r=>r.json()).then(j=>j.presentation.id)`);
  const dupSlug = await b.ev(`fetch("/api/presentations/${dupId}/status",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({status:"password",password:"open-sesame-1"})}).then(r=>r.json()).then(j=>j.presentation.slug)`);

  // Public unlock + 404 pages are always dark, whatever the OS says.
  for (const sch of ["light", "dark"]) {
    await b.scheme(sch);
    for (const path of [`/p/${dupSlug}`, "/p/not-a-real-deck-xyz"]) {
      // localhost has no session cookie (the signed-in owner is on 127.0.0.1), so this is what a visitor sees
      await b.send("Page.navigate", { url: B.replace("127.0.0.1", "localhost") + path }); await wait(900);
      const bg = await b.ev(`getComputedStyle(document.body).backgroundColor`);
      const m = bg.match(/\d+/g).map(Number);
      check(`public page is dark with OS=${sch} (${path.startsWith("/p/not") ? "404" : "unlock"})`, (m[0] + m[1] + m[2]) / 3 < 50, bg);
    }
  }
  await b.scheme("dark");

  // Exports: the HTML file opens and renders with the network off; the print view paginates one slide per page.
  await b.go("/", 600);
  await b.ev(`fetch("/api/presentations/${DECK}/export/html").then(r=>r.text()).then(t=>{window.__blob=URL.createObjectURL(new Blob([t],{type:"text/html"}));return 1})`);
  const blobUrl = await b.ev(`window.__blob`);
  await b.send("Network.enable");
  await b.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await b.send("Page.navigate", { url: blobUrl }); await wait(1800);
  const off = await b.ev(`({slides:document.querySelectorAll("section.slide").length,font:document.fonts.check('24px "'+getComputedStyle(document.querySelector("h1,h2")).fontFamily.split(",")[0].replace(/"/g,"")+'"'),net:performance.getEntriesByType("resource").filter(r=>/^https?:/.test(r.name)).length,title:document.title})`);
  check("exported HTML renders offline: all slides, no network requests", off.slides >= 3 && off.net === 0, JSON.stringify(off));
  await b.send("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await b.go(`/api/presentations/${DECK}/export/pdf`, 1500);
  const pdf = await b.send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true });
  const fs = await import("node:fs");
  fs.writeFileSync("/tmp/vellum-export.pdf", Buffer.from(pdf.result.data, "base64"));
  const { execSync } = await import("node:child_process");
  const info = execSync("pdfinfo /tmp/vellum-export.pdf").toString();
  const pages = Number(/Pages:\s+(\d+)/.exec(info)[1]), size = /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info);
  const slideN = await b.ev(`document.querySelectorAll("section.slide").length`);
  check("PDF print view: one slide per page", pages === slideN && slideN >= 3, `${pages} pages / ${slideN} slides`);
  check("PDF pages are 16:9", Math.abs(Number(size[1]) / Number(size[2]) - 16 / 9) < 0.01, size[0]);
  await b.go("/", 600);
  await b.ev(`Promise.all(["${dupId}"].map(id=>fetch("/api/presentations/"+id,{method:"DELETE"}).then(()=>fetch("/api/presentations/"+id+"?permanent=1",{method:"DELETE"}))))`);

  // Reduced motion kills animation.
  await b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await b.go("/", 1500);
  check("reduced motion disables transitions", (await b.ev(`getComputedStyle(document.querySelector("button")).transitionDuration`)) === "0s");
} finally { b.close(); }
console.log(failed ? `${failed} failed` : "all ui checks passed");
process.exit(failed ? 1 : 0);
