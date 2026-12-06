import { Hono } from "hono";
import type { AppEnv } from "./env";
import { createDb } from "./db";
import { crawlerPolicy } from "./middleware/crawlers";
import { readOnlyGuard, requireUser, sameOrigin } from "./middleware/auth";
import { handlePublic, handleUnlock } from "./services/public";
import { admin } from "./routes/admin";
import { ingests, uploads } from "./routes/uploads";
import { auth } from "./routes/auth";
import { settings } from "./routes/settings";
import { designSystems } from "./routes/designSystems";
import { presentations } from "./routes/presentations";
import { assetCatalog, searchAssets } from "./services/assets";
import { oauth } from "./mcp/oauth";
import { mcp } from "./mcp/server";
import { preview } from "./mcp/preview";
import { mcpSettings, oauthConsent } from "./routes/mcp";

const app = new Hono<AppEnv>();

// No indexing, anywhere: every response (API, studio, static files, public decks) carries this header.
app.use("*", async (c, next) => {
  await next();
  const res = new Response(c.res.body, c.res);
  res.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet");
  c.res = res;
});
app.use("*", crawlerPolicy);

app.get("/robots.txt", (c) => c.text("User-agent: *\nDisallow: /\n"));
app.get("/sitemap.xml", (c) => c.text("Not found", 404));

// ---- public decks: /p/{name}-{shortid} (status, password, redirects, share meta in services/public.ts) ----
const pub = new Hono<AppEnv>();
pub.use("*", async (c, next) => {
  const { db, client } = createDb(c.env);
  c.set("db", db);
  try { await next(); } finally { c.executionCtx.waitUntil(client.end({ timeout: 5 }).catch(() => {})); }
});
pub.get("/:slug", handlePublic);
pub.post("/:slug/unlock", handleUnlock);
app.route("/p", pub);

// ---- uploaded media (logos, slide images): unguessable keys, served inert ----
app.get("/media/*", async (c) => {
  const key = c.req.path.slice(1);
  if (!/^media\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|jpg|webp|svg|gif)$/.test(key)) return c.text("Not found", 404);
  const obj = await c.env.BUCKET.get(key);
  if (!obj) return c.text("Not found", 404);
  return new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream", "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" } });
});

// ---- MCP server (bearer tokens only, no cookies) + OAuth authorization server + signed previews ----
const oauthRoutes = new Hono<AppEnv>();
oauthRoutes.use("*", async (c, next) => {
  const { db, client } = createDb(c.env);
  c.set("db", db);
  try { await next(); } finally { c.executionCtx.waitUntil(client.end({ timeout: 5 }).catch(() => {})); }
});
oauthRoutes.route("/", oauth);
for (const p of ["/.well-known/*", "/oauth/register", "/oauth/token", "/oauth/revoke"]) app.all(p, (c) => oauthRoutes.fetch(c.req.raw, c.env, c.executionCtx));
app.route("/mcp", mcp);
app.route("/preview", preview);

// ---- API ----
const api = new Hono<AppEnv>();
api.use("*", sameOrigin);
api.use("*", async (c, next) => {
  const { db, client } = createDb(c.env);
  c.set("db", db);
  try { await next(); } finally { c.executionCtx.waitUntil(client.end({ timeout: 5 }).catch(() => {})); }
});
api.route("/auth", auth);
api.use("*", requireUser);
api.use("*", readOnlyGuard);
api.route("/admin", admin);
api.route("/uploads", uploads);
api.route("/ingests", ingests);
api.route("/settings", settings);
api.route("/design-systems", designSystems);
api.route("/presentations", presentations);
api.route("/oauth", oauthConsent);
api.route("/mcp", mcpSettings);
api.get("/assets/catalog", async (c) => c.json(await assetCatalog(c.var.db)));
api.get("/assets/search", async (c) => c.json({ assets: (await searchAssets(c.var.db, c.req.query("q") ?? "", c.req.query("kind"), 80)).map(({ payload, ...a }) => a) }));
api.post("/media", async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "No file" }, 400);
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return c.json({ error: "Use PNG, JPG, WebP or GIF." }, 400);
  if (file.size > 4_000_000) return c.json({ error: "Max 4 MB." }, 400);
  const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" }[file.type]!;
  const key = `media/${c.var.user.id}/${crypto.randomUUID()}.${ext}`;
  await c.env.BUCKET.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });
  return c.json({ url: `/${key}` });
});
api.get("/config", (c) => c.json({ contentOrigin: c.env.CONTENT_ORIGIN ?? null }));
api.onError((err, c) => {
  console.error("API error:", err.message); // never log request bodies (may contain tokens)
  return c.json({ error: "Something went wrong on the server." }, 500);
});
app.route("/api", api);

// ---- studio SPA + static files (fonts, vendor scripts) ----
app.all("*", async (c) => {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  // Sandboxed preview iframes have an opaque origin; fonts need CORS to load there.
  if (c.req.path.startsWith("/fonts/") || c.req.path.startsWith("/vendor/")) {
    const out = new Response(res.body, res);
    out.headers.set("access-control-allow-origin", "*");
    return out;
  }
  return res;
});

export default app;
