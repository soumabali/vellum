import { Hono, type Context } from "hono";
import { eq } from "drizzle-orm";
import type { AppEnv } from "../env";
import { createDb, schema } from "../db";
import { deriveKey, hmac, safeEqual } from "../lib/security";
import { renderPresentation } from "../services/render";
import { demoDocument } from "../../shared/demo";
import { getVersion, listVersions } from "../services/dsVersions";
import { baseHeaders, DECK_CSP, escHtml, MARK_SVG, PUBLIC_PAGE_CSS } from "../services/public";
import type { DesignSystem } from "../db/schema";

/**
 * Short-lived signed preview links for design systems (created by the MCP preview tool).
 * The link always shows the newest version (the draft, if there is one); ?compare=1 shows it next to the previous one.
 * Decks render in a sandboxed iframe (opaque origin, no cookies), the wrapper has no scripts.
 */
export const PREVIEW_TTL = 30 * 60;
const LABEL = "vellum-mcp-preview-v1";
const sign = async (env: AppEnv["Bindings"], ds: Pick<DesignSystem, "id" | "userId">, exp: number) => hmac(await deriveKey(env.APP_ENCRYPTION_KEY, LABEL), `${ds.id}.${ds.userId}.${exp}`);

export async function previewUrl(env: AppEnv["Bindings"], origin: string, ds: Pick<DesignSystem, "id" | "userId">, compare = false) {
  const exp = Math.floor(Date.now() / 1000) + PREVIEW_TTL;
  return { url: `${origin}/preview/ds/${ds.id}/${exp}/${await sign(env, ds, exp)}${compare ? "?compare=1" : ""}`, expiresAt: new Date(exp * 1000) };
}

/** The version shown as "previous": the active one while a draft is pending, else the one before the active. */
export async function compareTargets(db: Parameters<typeof listVersions>[0], ds: DesignSystem) {
  const versions = await listVersions(db, ds);
  const latest = ds.draftVersion ?? ds.activeVersion;
  const previous = ds.draftVersion ? ds.activeVersion : versions.find((v) => v.version < latest)?.version ?? null;
  return { latest, previous };
}

export const preview = new Hono<AppEnv>();
preview.use("*", async (c, next) => {
  const { db, client } = createDb(c.env);
  c.set("db", db);
  try { await next(); } finally { c.executionCtx.waitUntil(client.end({ timeout: 5 }).catch(() => {})); }
});

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const message = (title: string, body: string, status: number) => new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(title)} · Vellum</title><style>${PUBLIC_PAGE_CSS}</style><body><main>${MARK_SVG}<h1>${escHtml(title)}</h1><p>${escHtml(body)}</p></main></body></html>`, { status, headers: { ...baseHeaders("no-store"), "content-security-policy": PAGE_CSP } });

async function verified(c: Context<AppEnv>) {
  const { id, exp, sig } = c.req.param() as { id: string; exp: string; sig: string };
  const e = Number(exp);
  if (!/^[0-9a-f-]{36}$/.test(id) || !Number.isInteger(e) || !/^[A-Za-z0-9_-]{20,100}$/.test(sig)) return { error: message("Preview not found", "This link is not valid.", 404) };
  const [ds] = await c.var.db.select().from(schema.designSystems).where(eq(schema.designSystems.id, id)).limit(1);
  // Signature binds design system + owner, so a deleted or transferred system invalidates the link.
  if (!ds || ds.deletedAt || !safeEqual(sig, await sign(c.env, ds, e))) return { error: message("Preview not found", "This link is not valid, or the design system was deleted.", 404) };
  if (e < Date.now() / 1000) return { error: message("Preview link expired", "Preview links last 30 minutes. Ask your assistant for a new preview link.", 410) };
  return { ds, exp: e, sig };
}

const PREVIEW_CSS = `${PUBLIC_PAGE_CSS}
body{justify-content:flex-start;align-items:stretch;gap:0;padding:0}
header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 24px;border-bottom:1px solid var(--border);background:var(--surface)}
header h1{margin:0;font-size:18px;line-height:26px}
.pill{display:inline-flex;align-items:center;font-size:12px;line-height:18px;font-weight:600;border:1px solid var(--border);border-radius:999px;padding:2px 10px;color:var(--muted)}
.pill.draft{color:var(--primary);border-color:color-mix(in srgb,var(--primary) 50%,transparent)}
nav{margin-left:auto;display:flex;gap:4px;border:1px solid var(--border);border-radius:8px;padding:3px}
nav a{color:var(--muted);text-decoration:none;font-size:13px;font-weight:600;padding:5px 12px;border-radius:6px}
nav a[aria-current=page]{background:var(--bg);color:var(--text)}
nav a:focus-visible{outline:2px solid var(--focus)}
.stage{flex:1;display:grid;gap:16px;padding:16px 24px 8px;grid-template-columns:1fr}
.stage.two{grid-template-columns:1fr 1fr}
@media (max-width:900px){.stage.two{grid-template-columns:1fr}}
figure{margin:0;display:flex;flex-direction:column;gap:8px}
figcaption{font-size:13px;color:var(--muted)}figcaption b{color:var(--text)}
.frame{aspect-ratio:16/9;width:100%;border:1px solid var(--border);border-radius:12px;overflow:hidden;background:#000}
.frame iframe{width:100%;height:100%;border:0;display:block}
.stage:not(.two) .frame{max-height:calc(100vh - 150px);margin:0 auto}
footer{padding:8px 24px 16px}`;

preview.get("/ds/:id/:exp/:sig", async (c) => {
  const v = await verified(c);
  if ("error" in v) return v.error;
  const { ds, exp, sig } = v;
  const { latest, previous } = await compareTargets(c.var.db, ds);
  const compare = c.req.query("compare") === "1" && previous != null;
  const base = `/preview/ds/${ds.id}/${exp}/${sig}`;
  const status = (n: number) => (n === ds.draftVersion ? "Draft" : n === ds.activeVersion ? "Active" : "Older");
  const fig = (n: number, label: string) => `<figure><figcaption><b>${label}</b> · version ${n} (${status(n)})</figcaption><div class="frame"><iframe src="${base}/frame?v=${n}" title="${escHtml(ds.name)} version ${n}" sandbox="allow-scripts" referrerpolicy="no-referrer" loading="lazy"></iframe></div></figure>`;
  const mins = Math.max(1, Math.round((exp * 1000 - Date.now()) / 60000));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escHtml(ds.name)} · Preview · Vellum</title><style>${PREVIEW_CSS}</style></head><body>
<header>${MARK_SVG}<h1>${escHtml(ds.name)}</h1><span class="pill${ds.draftVersion ? " draft" : ""}">${ds.draftVersion ? `Draft v${ds.draftVersion}, not active yet` : `Active v${ds.activeVersion}`}</span>
<nav aria-label="View"><a href="${base}"${compare ? "" : ' aria-current="page"'}>Latest</a>${previous != null ? `<a href="${base}?compare=1"${compare ? ' aria-current="page"' : ""}>Compare with previous</a>` : ""}</nav></header>
<div class="stage${compare ? " two" : ""}">${compare ? fig(previous!, "Previous") + fig(latest, "Latest") : fig(latest, "Latest")}</div>
<footer>Sample deck rendered with the real Vellum renderer. Click a slide and use the arrow keys to page through. Link expires in about ${mins} min.${ds.draftVersion ? " Activate the draft in Vellum › Design systems to use it for new decks." : ""}</footer>
</body></html>`;
  return new Response(html, { headers: { ...baseHeaders("private, no-store"), "content-security-policy": PAGE_CSP } });
});

preview.get("/ds/:id/:exp/:sig/frame", async (c) => {
  const v = await verified(c);
  if ("error" in v) return v.error;
  const n = Number(c.req.query("v"));
  const row = Number.isInteger(n) ? await getVersion(c.var.db, v.ds, n) : null;
  if (!row) return message("Version not found", "This version does not exist.", 404);
  const html = await renderPresentation(c.var.db, demoDocument(v.ds.name.slice(0, 40)), row.tokens, "preview", 0);
  return new Response(html, { headers: { ...baseHeaders("private, no-store"), "content-security-policy": `sandbox allow-scripts; ${DECK_CSP}; frame-ancestors 'self'` } });
});
