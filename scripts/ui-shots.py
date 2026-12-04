# UI walkthrough + screenshots (Playwright, Python). Used to verify the studio visually.
# Usage: python scripts/ui-shots.py <presentationId> <slug> <designSystemId> <outdir>
import sys, asyncio
from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:8787"
pid, slug, dsid, out = sys.argv[1:5]

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        ctx = await b.new_context(viewport={"width": 1600, "height": 960}, device_scale_factor=1)
        pg = await ctx.new_page()
        pg.on("console", lambda m: m.type == "error" and print("console error:", m.text))
        await pg.goto(BASE + "/")
        await pg.wait_for_selector("text=Sign in")
        await pg.screenshot(path=f"{out}/01-login.png")
        await pg.fill("input[type=email]", "wayan@vellum.local")
        await pg.fill("input[type=password]", "vellum-local-2026")
        await pg.click("button.primary")
        await pg.wait_for_selector("text=Presentations")
        await pg.wait_for_timeout(500)
        await pg.screenshot(path=f"{out}/02-presentations.png")
        await pg.goto(f"{BASE}/design-systems/{dsid}")
        await pg.wait_for_selector("iframe.preview-frame")
        await pg.wait_for_timeout(2500)
        await pg.screenshot(path=f"{out}/03-design-system-editor.png")
        await pg.goto(f"{BASE}/studio/{pid}")
        await pg.wait_for_selector(".ol-item")
        await pg.wait_for_timeout(1500)
        # navigate to slide 3 (stats) via outline, then ask a follow-up through the UI
        items = await pg.query_selector_all(".ol-item")
        await items[3].click()
        await pg.wait_for_timeout(2200)
        await pg.screenshot(path=f"{out}/04-studio.png")
        await pg.fill(".composer textarea", "Change the accent to #e8794a on this deck")
        await pg.click(".composer button.primary")
        await pg.wait_for_selector("text=Done: set_tokens", timeout=20000)
        await pg.wait_for_timeout(2500)
        await pg.screenshot(path=f"{out}/05-studio-after-chat-edit.png")
        await pg.click("text=↶ Undo")
        await pg.wait_for_timeout(2500)
        await pg.screenshot(path=f"{out}/06-studio-after-undo.png")
        await pg.goto(f"{BASE}/settings")
        await pg.wait_for_selector("text=AI provider")
        await pg.screenshot(path=f"{out}/07-settings.png")
        # public page at presentation size, reduced motion for final-state stills
        pub = await b.new_page(viewport={"width": 1920, "height": 1080})
        await pub.emulate_media(reduced_motion="reduce")
        r = await pub.goto(f"{BASE}/p/{slug}")
        print("public status", r.status, "x-robots-tag:", r.headers.get("x-robots-tag"))
        await pub.wait_for_timeout(800)
        n = await pub.evaluate("document.querySelectorAll('.slide').length")
        for i in range(n):
            await pub.evaluate(f"window.postMessage({{type:'vellum:goto',index:{i}}},'*')")
            await pub.wait_for_timeout(350)
            await pub.screenshot(path=f"{out}/slide-{i+1:02d}.png")
        # one frame mid-transition with motion enabled
        mov = await b.new_page(viewport={"width": 1920, "height": 1080})
        await mov.goto(f"{BASE}/p/{slug}#3")
        await mov.wait_for_timeout(2600)
        await mov.keyboard.press("ArrowRight")
        await mov.wait_for_timeout(260)
        await mov.screenshot(path=f"{out}/transition-mid.png")
        await b.close()

asyncio.run(main())
