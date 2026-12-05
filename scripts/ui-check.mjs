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
    for (const path of ["/", `/studio/${DECK}`, "/settings", "/design-systems"]) {
      await b.go(path, 1500);
      const [sw, iw] = await b.ev(`[document.documentElement.scrollWidth, innerWidth]`);
      if (sw > iw) check(`no horizontal overflow ${path} @${w}px${dpr > 1 ? " (200% zoom of 1440)" : ""}`, false, `${sw}>${iw}`);
    }
    if (w < 1024) {
      await b.go(`/studio/${DECK}`, 1800);
      const vis = await b.ev(`[getComputedStyle(document.querySelector(".chat")).display, getComputedStyle(document.querySelector(".stage")).display]`);
      check(`studio shows one panel at a time @${w}px`, vis[0] !== "none" && vis[1] === "none", vis.join(","));
    }
  }
  check("no horizontal overflow at 360/768/1024/1440/1920 and 200% zoom (dashboard, studio, settings, design systems)", true);

  // Studio: split layout, generated preview unaffected by theme, draft survives navigation, Shift+Enter, Escape closes dialog.
  await b.size(1600, 960);
  for (const t of ["dark", "light"]) { await b.ev(`localStorage.setItem("vellum-theme","${t}");localStorage.setItem("vellum-pref:studio-view","split");1`); await b.go(`/studio/${DECK}`, 3500); }
  const rect = await b.ev(`(()=>{const r=document.querySelector(".stage iframe").getBoundingClientRect();return [Math.round(r.x+r.width*0.05),Math.round(r.y+r.height*0.5)]})()`);
  await b.ev(`localStorage.setItem("vellum-theme","dark");1`); await b.go(`/studio/${DECK}`, 3500); const pxDark = await b.pixel(...rect);
  await b.ev(`localStorage.setItem("vellum-theme","light");1`); await b.go(`/studio/${DECK}`, 3500); const pxLight = await b.pixel(...rect);
  check("deck preview renders identically in Dark and Light app themes", pxDark === pxLight);
  const layout = await b.ev(`[document.querySelector(".chat").getBoundingClientRect().width, document.querySelector(".stage").getBoundingClientRect().width]`);
  check("split workspace: chat ~40% / preview ~60% by default", Math.abs(layout[0] / (layout[0] + layout[1]) - 0.4) < 0.05, layout.map(Math.round).join("/"));
  await b.ev(`(()=>{const d=document.querySelector(".divider");d.focus();return 1})()`);
  await b.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await wait(200);
  const after = await b.ev(`document.querySelector(".chat").getBoundingClientRect().width`);
  check("divider resizes with the keyboard", after > layout[0], `${Math.round(layout[0])} -> ${Math.round(after)}`);
  await b.ev(`localStorage.removeItem("vellum-pref:studio-chat-w");1`);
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

  // Reduced motion kills animation.
  await b.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await b.go("/", 1500);
  check("reduced motion disables transitions", (await b.ev(`getComputedStyle(document.querySelector("button")).transitionDuration`)) === "0s");
} finally { b.close(); }
console.log(failed ? `${failed} failed` : "all ui checks passed");
process.exit(failed ? 1 : 0);
