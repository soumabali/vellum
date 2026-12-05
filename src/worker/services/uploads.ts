import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { schema } from "../db";
import type { Env } from "../env";
import { extractDesign, type Extracted } from "../../shared/ingest";

export const UPLOAD_LIMITS = {
  htmlBytes: 10 * 1024 * 1024, // the HTML file itself (inline data: URIs included)
  assetBytes: 5 * 1024 * 1024, // any single asset (uploaded or extracted from a data: URI)
  totalBytes: 25 * 1024 * 1024, // all assets together
  assetCount: 200,
  inlineMinBytes: 2048, // smaller data: URIs stay inline
};

const MIME: Record<string, string> = {
  css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8", json: "application/json",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav",
};
const EXT_FOR: Record<string, string> = Object.fromEntries(Object.entries(MIME).map(([e, m]) => [m.split(";")[0], e]));
Object.assign(EXT_FOR, { "image/jpg": "jpg", "application/font-woff": "woff", "application/font-woff2": "woff2", "application/x-font-ttf": "ttf", "application/x-font-woff": "woff", "font/opentype": "otf", "application/javascript": "js", "text/javascript": "js" });

export const assetMime = (path: string) => MIME[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;
export const contentPrefix = (uploadId: string) => `content/${uploadId}/`;

export class UploadError extends Error {}

const safeName = (name: string) => name.split(/[\\/]/).pop()!.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 100);

function decodeB64(s: string): Uint8Array {
  const clean = s.replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface UploadResult { upload: typeof schema.uploads.$inferSelect; title: string; extracted: Extracted }

/**
 * Stores the original HTML untouched, then a served copy where large data: URIs and the
 * uploaded side files live under assets/. Everything is served only from the content origin.
 */
export async function storeUpload(env: Env, db: Db, userId: string, file: File, sideFiles: File[]): Promise<UploadResult> {
  if (!/\.html?$/i.test(file.name) && !/text\/html/.test(file.type)) throw new UploadError("Upload an .html file.");
  if (file.size > UPLOAD_LIMITS.htmlBytes) throw new UploadError(`HTML is larger than ${UPLOAD_LIMITS.htmlBytes / 1048576} MB.`);
  if (sideFiles.length > 60) throw new UploadError("At most 60 extra files.");
  const original = await file.text();
  if (!/<(html|body|head|section|div|style)\b/i.test(original)) throw new UploadError("That file does not look like HTML.");
  const id = crypto.randomUUID();
  const prefix = contentPrefix(id);
  const assets: { path: string; size: number; mime: string }[] = [];
  let total = 0;
  const extraCss: string[] = [];
  const put = async (path: string, body: ArrayBuffer | Uint8Array | string, mime: string, size: number) => {
    if (size > UPLOAD_LIMITS.assetBytes) throw new UploadError(`${path.split("/").pop()} is larger than 5 MB.`);
    if (total + size > UPLOAD_LIMITS.totalBytes) throw new UploadError("Assets exceed 25 MB in total.");
    if (assets.length >= UPLOAD_LIMITS.assetCount) throw new UploadError(`More than ${UPLOAD_LIMITS.assetCount} assets.`);
    total += size;
    await env.BUCKET.put(prefix + path, body, { httpMetadata: { contentType: mime }, customMetadata: { userId, uploadId: id } });
    assets.push({ path, size, mime });
  };

  let served = original;
  // 1) Side files the user attached (images, css, fonts, js): referenced by name from the HTML.
  for (const f of sideFiles) {
    const name = safeName(f.name);
    const mime = assetMime(name);
    if (!name || !mime) throw new UploadError(`${f.name}: unsupported file type.`);
    const buf = await f.arrayBuffer();
    await put(`assets/${name}`, buf, mime, buf.byteLength);
    if (name.endsWith(".css")) extraCss.push(new TextDecoder().decode(buf));
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // src="img/logo.png" / href='./styles.css' / url(fonts/x.woff2) -> assets/<name>
    served = served.replace(new RegExp(`((?:src|href|poster)\\s*=\\s*["']|url\\(\\s*["']?)(?![a-z]+:|//|#)[^"')\\s]*?${esc}(?=["')\\s?#])`, "gi"), `$1assets/${name}`);
  }
  // 2) Big inline data: URIs move to R2 (keeps the HTML small and cacheable).
  let n = 0;
  const pending: Promise<void>[] = [];
  served = served.replace(/data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/gi, (whole, mimeRaw: string, data: string) => {
    if (whole.length < UPLOAD_LIMITS.inlineMinBytes) return whole;
    const ext = EXT_FOR[mimeRaw.toLowerCase()];
    if (!ext) return whole;
    const bytes = (data.replace(/\s+/g, "").length * 3) / 4;
    if (bytes > UPLOAD_LIMITS.assetBytes || total + bytes > UPLOAD_LIMITS.totalBytes || assets.length + pending.length >= UPLOAD_LIMITS.assetCount) return whole;
    const path = `assets/inline-${++n}.${ext}`;
    pending.push((async () => { const buf = decodeB64(data); await put(path, buf, MIME[ext], buf.byteLength); })());
    return path;
  });
  await Promise.all(pending);

  const originalKey = `uploads/${userId}/${id}/original.html`;
  await env.BUCKET.put(originalKey, original, { httpMetadata: { contentType: "text/html; charset=utf-8" }, customMetadata: { userId, uploadId: id } });
  await env.BUCKET.put(prefix + "index.html", served, { httpMetadata: { contentType: "text/html; charset=utf-8" }, customMetadata: { userId, uploadId: id } });

  const extracted = extractDesign(original, extraCss);
  const [upload] = await db.insert(schema.uploads).values({
    id, userId, name: safeName(file.name) || "deck.html", size: file.size, originalKey, servedKey: prefix + "index.html", assets, extracted: extracted as unknown as Record<string, unknown>,
  }).returning();
  const rawTitle = original.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const title = (rawTitle || upload.name.replace(/\.html?$/i, "").replace(/[-_]+/g, " ")).slice(0, 200) || "Uploaded deck";
  return { upload, title: decodeEntities(title), extracted };
}

const decodeEntities = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

export async function deleteUploadObjects(env: Env, db: Db, u: typeof schema.uploads.$inferSelect) {
  const keys = [u.originalKey, u.servedKey, ...u.assets.map((a) => contentPrefix(u.id) + a.path)];
  for (let i = 0; i < keys.length; i += 100) await env.BUCKET.delete(keys.slice(i, i + 100));
  await db.delete(schema.uploads).where(eq(schema.uploads.id, u.id));
}

/** Plain text per section, for "Convert to Vellum format" (sent to the user's own AI provider). */
export function htmlToOutline(html: string, max = 60_000): string {
  const body = html.replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ");
  const sections = body.split(/<(?:section|article)\b[^>]*>|<div[^>]*class\s*=\s*["'][^"']*\bslide\b[^"']*["'][^>]*>/i);
  const text = (s: string) => decodeEntities(s.replace(/<(h[1-6])[^>]*>/gi, "\n# ").replace(/<(li)[^>]*>/gi, "\n- ").replace(/<(br|p|div|tr)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  const parts = (sections.length > 1 ? sections.slice(1) : [body]).map(text).filter(Boolean);
  return parts.map((p, i) => `--- Slide ${i + 1} ---\n${p}`).join("\n\n").slice(0, max);
}

/** Copies an uploaded deck (original, served copy and every asset in R2) under a new upload id. The ingest/design-system history is not copied. */
export async function duplicateUpload(env: Env, db: Db, userId: string, u: typeof schema.uploads.$inferSelect) {
  const id = crypto.randomUUID();
  const prefix = contentPrefix(id);
  const meta = { userId, uploadId: id };
  const copy = async (from: string, to: string, fallbackType: string) => {
    const o = await env.BUCKET.get(from);
    if (!o) throw new UploadError("Part of the uploaded deck is missing, so it can't be duplicated.");
    await env.BUCKET.put(to, await o.arrayBuffer(), { httpMetadata: { contentType: o.httpMetadata?.contentType ?? fallbackType }, customMetadata: meta });
  };
  const originalKey = `uploads/${userId}/${id}/original.html`;
  await copy(u.originalKey, originalKey, "text/html; charset=utf-8");
  await copy(u.servedKey, prefix + "index.html", "text/html; charset=utf-8");
  const queue = [...u.assets];
  await Promise.all(Array.from({ length: Math.min(6, queue.length) }, async () => {
    for (let a = queue.shift(); a; a = queue.shift()) await copy(contentPrefix(u.id) + a.path, prefix + a.path, a.mime);
  }));
  const [row] = await db.insert(schema.uploads).values({ id, userId, name: u.name, size: u.size, originalKey, servedKey: prefix + "index.html", assets: u.assets, extracted: u.extracted }).returning();
  return row;
}
