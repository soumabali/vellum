import type { Env } from "../env";
import type { schema } from "../db";
import { contentPrefix, assetMime } from "./uploads";

/** Export limits: a self-contained file is built in memory, so keep it bounded. */
export const EXPORT_MAX_BYTES = 60 * 1024 * 1024;
const REMOTE_IMAGE_MAX = 3 * 1024 * 1024;
const REMOTE_IMAGE_COUNT = 8;
const FONT_MIME = "font/woff2";

export class ExportError extends Error { constructor(msg: string, public status = 400) { super(msg); } }

export function toDataUri(buf: ArrayBuffer, mime: string) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(bin)}`;
}
const escScript = (js: string) => js.replace(/<\/(script)/gi, "<\\/$1");
const escStyle = (css: string) => css.replace(/<\/(style)/gi, "<\\/$1");
const decodeAttr = (s: string) => s.replace(/&amp;/g, "&");

async function pLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

const guard = (html: string) => { if (html.length > EXPORT_MAX_BYTES) throw new ExportError("This deck is too large to export as a single file.", 413); return html; };

/** A public https image host we are willing to fetch for inlining (no IP literals, localhost or internal names). */
export function inlinableRemoteUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.port || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || /(^|\.)(localhost|local|internal|lan|home|corp|test|invalid)$/.test(h)) return null;
    return u;
  } catch { return null; }
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Makes a rendered Vellum deck fully self-contained: fonts, uploaded media, chart/animation scripts and
 * (best effort) https images are embedded. Nothing needs the network, and no account data is included.
 */
export async function inlineDeckHtml(env: Pick<Env, "ASSETS" | "BUCKET">, html: string, origin: string, remoteFetch: Fetcher = fetch): Promise<string> {
  // 1) /vendor scripts become inline scripts.
  const scripts = [...new Set([...html.matchAll(/<script src="(\/vendor\/[\w.-]+\.js)"><\/script>/g)].map((m) => m[1]))];
  for (const path of scripts) {
    const res = await env.ASSETS.fetch(new Request(origin + path));
    if (!res.ok) throw new ExportError(`Missing bundled script ${path}`, 500);
    const js = escScript(await res.text());
    html = html.replaceAll(`<script src="${path}"></script>`, () => `<script>${js}</script>`);
  }
  // 2) /fonts and /media references (src=, url(), CSS-escaped urls) become data URIs.
  const local = [...new Set([...html.matchAll(/(?:["'(]|&quot;)(\/(?:fonts|media)\/[A-Za-z0-9_./-]+)/g)].map((m) => m[1]))];
  const data = new Map<string, string>();
  await pLimit(local, 6, async (path) => {
    if (path.startsWith("/fonts/")) {
      const res = await env.ASSETS.fetch(new Request(origin + path));
      if (res.ok) data.set(path, toDataUri(await res.arrayBuffer(), FONT_MIME));
    } else {
      const key = path.slice(1);
      if (!/^media\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(png|jpg|webp|svg|gif)$/.test(key)) return;
      const obj = await env.BUCKET.get(key);
      if (obj) data.set(path, toDataUri(await obj.arrayBuffer(), obj.httpMetadata?.contentType ?? "application/octet-stream"));
    }
  });
  html = html.replace(/(["'(]|&quot;)(\/(?:fonts|media)\/[A-Za-z0-9_./-]+)/g, (whole, q: string, path: string) => (data.has(path) ? q + data.get(path) : whole));
  // 3) https images: fetched with a short timeout and hard limits; failures stay linked.
  const remotes = [...new Set([...html.matchAll(/(?:src="|url\(&quot;|url\("|url\()(https:\/\/[^"&)\s]+(?:&amp;[^"&)\s]*)*)/g)].map((m) => m[1]))].slice(0, REMOTE_IMAGE_COUNT);
  const got = new Map<string, string>();
  await pLimit(remotes, 4, async (esc) => {
    const u = inlinableRemoteUrl(decodeAttr(esc));
    if (!u) return;
    try {
      const res = await remoteFetch(u.toString(), { redirect: "manual", signal: AbortSignal.timeout(4000), headers: { accept: "image/*" } });
      const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (!res.ok || !/^image\/(png|jpe?g|webp|gif|avif|svg\+xml)$/.test(type)) return;
      if (Number(res.headers.get("content-length") ?? 0) > REMOTE_IMAGE_MAX) return;
      const buf = await res.arrayBuffer();
      if (buf.byteLength <= REMOTE_IMAGE_MAX) got.set(esc, toDataUri(buf, type));
    } catch { /* stays linked */ }
  });
  for (const [esc, uri] of got) html = html.split(esc).join(uri);
  return guard(html);
}

/** PDF = the same self-contained file, opened in a sandboxed tab that calls print() (the deck's @media print gives one 16:9 slide per page). */
export function withPrintScript(html: string): string {
  const s = `<script>addEventListener("load",function(){function go(){setTimeout(function(){print()},400)}if(document.fonts&&document.fonts.ready){document.fonts.ready.then(go,go)}else{go()}})</script>`;
  return html.replace("</body>", () => `${s}</body>`);
}
export const PRINT_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: https:; connect-src 'none'; media-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-scripts allow-modals";

/** Uploaded HTML deck: the stored copy (original content, large data: URIs moved to R2) with every uploaded asset embedded again. */
export async function exportUploadedHtml(env: Pick<Env, "BUCKET">, u: typeof schema.uploads.$inferSelect): Promise<string> {
  const obj = await env.BUCKET.get(u.servedKey);
  if (!obj) throw new ExportError("The uploaded file is missing.", 404);
  let html = await obj.text();
  const have = new Map(u.assets.map((a) => [a.path.replace(/^assets\//, ""), a]));
  const cache = new Map<string, ArrayBuffer>();
  let total = html.length;
  const load = async (name: string) => {
    if (!have.has(name)) return null;
    if (!cache.has(name)) {
      const o = await env.BUCKET.get(contentPrefix(u.id) + `assets/${name}`);
      if (!o) return null;
      const b = await o.arrayBuffer(); total += b.byteLength;
      if (total > EXPORT_MAX_BYTES) throw new ExportError("This deck is too large to export as a single file.", 413);
      cache.set(name, b);
    }
    return cache.get(name)!;
  };
  const mimeOf = (name: string) => have.get(name)?.mime?.split(";")[0] ?? assetMime(name)?.split(";")[0] ?? "application/octet-stream";
  const names = new Set([...html.matchAll(/(?:["'(]\s*)assets\/([\w.-]+)/g)].map((m) => m[1]));
  // stylesheets: embed as <style>, with their own url(...) references (looked up by file name) embedded too
  const cssFor = async (name: string) => {
    const raw = await load(name);
    if (!raw) return null;
    let css = new TextDecoder().decode(raw);
    const refs = [...new Set([...css.matchAll(/url\(\s*["']?(?!data:|https?:|\/\/|#)([^"')\s?#]+)/gi)].map((m) => m[1]))];
    for (const ref of refs) {
      const base = ref.split("/").pop()!;
      const buf = base.endsWith(".css") ? null : await load(base);
      if (buf) css = css.split(ref).join(toDataUri(buf, mimeOf(base)));
    }
    return escStyle(css);
  };
  for (const name of [...names].filter((n) => n.endsWith(".css"))) {
    const css = await cssFor(name);
    if (css === null) continue;
    html = html.replace(new RegExp(`<link\\b[^>]*href=["']assets/${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["'][^>]*>`, "gi"), () => `<style>${css}</style>`);
  }
  // scripts
  for (const name of [...names].filter((n) => /\.m?js$/.test(n))) {
    const buf = await load(name);
    if (!buf) continue;
    const js = escScript(new TextDecoder().decode(buf));
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    html = html.replace(new RegExp(`<script\\b([^>]*?)\\ssrc=["']assets/${esc}["']([^>]*)>\\s*</script>`, "gi"), (_m, a: string, b: string) => `<script${(a + b).replace(/\s(defer|async|crossorigin|integrity="[^"]*")/g, "")}>${js}</script>`);
  }
  // everything else (images, fonts, media, inline style url()s)
  const refs = [...new Set([...html.matchAll(/(?:["'(]\s*)assets\/([\w.-]+)(?=["')\s])/g)].map((m) => m[1]))];
  const uris = new Map<string, string>();
  for (const name of refs) { const buf = await load(name); if (buf) uris.set(name, toDataUri(buf, mimeOf(name))); }
  html = html.replace(/(["'(]\s*)assets\/([\w.-]+)(?=["')\s])/g, (whole, q: string, name: string) => (uris.has(name) ? q + uris.get(name) : whole));
  return guard(html);
}
