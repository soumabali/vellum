/**
 * vellum-content: serves uploaded HTML decks from a separate origin (never the app origin), so
 * uploaded scripts can never read Vellum cookies, call the API, or touch the studio DOM.
 *
 *   GET /s/{uploadId}/{exp}/{sig}/{path}   sig = HMAC(CONTENT_SIGNING_KEY, "{uploadId}.{exp}")
 *
 * The app signs short-lived URLs (6 h); this Worker only checks the signature and streams from R2.
 * Every response carries a strict CSP with `sandbox` (opaque origin even if opened directly) and
 * frame-ancestors limited to the app origin(s). No database, no secrets besides the signing key.
 */
interface Env {
  BUCKET: R2Bucket;
  CONTENT_SIGNING_KEY?: string; // base64 of HMAC(APP_ENCRYPTION_KEY, "vellum-content-signing-v1"), set by CI
  APP_ORIGINS?: string; // comma-separated origins allowed to frame content
}

const NOINDEX = "noindex, nofollow, noarchive, nosnippet, noimageindex";
const enc = new TextEncoder();
const unb64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/[+/=]/g, (ch) => ({ "+": "-", "/": "_", "=": "" })[ch]!);

export function contentCsp(appOrigins: string) {
  return [
    "default-src 'self' data: blob:",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https:",
    "style-src 'self' 'unsafe-inline' https:",
    "font-src 'self' data: https:",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "connect-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'self' blob:",
    "form-action 'none'",
    "base-uri 'self'",
    `frame-ancestors ${appOrigins || "'none'"}`,
    "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox",
  ].join("; ");
}

async function sign(keyB64: string, msg: string) {
  const key = await crypto.subtle.importKey("raw", unb64(keyB64), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
}
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const text = (body: string, status: number, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "x-robots-tag": NOINDEX, "x-content-type-options": "nosniff", "cache-control": "no-store", ...extra } });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return text("Method not allowed", 405);
    if (url.pathname === "/robots.txt") return text("User-agent: *\nDisallow: /\n", 200);
    if (url.pathname === "/" || url.pathname === "") return text("Vellum content origin. Nothing to see here.", 200);
    const m = url.pathname.match(/^\/s\/([0-9a-f-]{36})\/(\d{9,11})\/([A-Za-z0-9_-]{43})\/(.*)$/);
    if (!m) return text("Not found", 404);
    const [, id, expS, sig, rawPath] = m;
    if (!env.CONTENT_SIGNING_KEY) return text("Not configured", 503);
    if (Number(expS) < Date.now() / 1000) return text("This link expired. Reload the presentation page.", 410);
    if (!safeEqual(sig, await sign(env.CONTENT_SIGNING_KEY, `${id}.${expS}`))) return text("Forbidden", 403);
    let path: string;
    try { path = decodeURIComponent(rawPath || "index.html"); } catch { return text("Bad path", 400); }
    if (path.endsWith("/")) path += "index.html";
    if (!/^(index\.html|assets\/[\w.-]{1,120})$/.test(path)) return text("Not found", 404);
    const obj = await env.BUCKET.get(`content/${id}/${path}`);
    if (!obj) return text("Not found", 404);
    const type = obj.httpMetadata?.contentType ?? "application/octet-stream";
    const origins = (env.APP_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean).join(" ");
    return new Response(req.method === "HEAD" ? null : obj.body, {
      headers: {
        "content-type": type,
        "content-security-policy": contentCsp(origins),
        "x-robots-tag": NOINDEX,
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=()",
        "cross-origin-resource-policy": "cross-origin",
        // Sandboxed documents have an opaque origin: fonts/modules from this origin need CORS.
        "access-control-allow-origin": "*",
        "cache-control": "private, max-age=3600",
        etag: obj.httpEtag,
      },
    });
  },
};
