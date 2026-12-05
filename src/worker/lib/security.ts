import type { Context } from "hono";
import { sql } from "drizzle-orm";
import type { Db } from "../db";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { b64, unb64 } from "./crypto";

const enc = new TextEncoder();
const b64url = (buf: ArrayBuffer | Uint8Array) => b64(buf).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]!);

/** Results of db.execute differ between postgres.js (array) and the Neon HTTP driver ({ rows }). */
export function rowsOf<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  return ((res as { rows?: T[] })?.rows ?? []) as T[];
}

export const clientIp = (c: Context<AppEnv>) => c.req.header("cf-connecting-ip") ?? c.req.header("x-real-ip") ?? "local";

/**
 * Fixed-window counter in Postgres (works on Workers without KV/Durable Objects).
 * Returns ok=false once `limit` hits within `windowSec`; every call counts.
 */
export async function rateLimit(db: Db, key: string, limit: number, windowSec: number) {
  const res = await db.execute(sql`
    insert into rate_limits (key, count, window_start) values (${key}, 1, now())
    on conflict (key) do update set
      count = case when rate_limits.window_start < now() - make_interval(secs => ${windowSec}) then 1 else rate_limits.count + 1 end,
      window_start = case when rate_limits.window_start < now() - make_interval(secs => ${windowSec}) then now() else rate_limits.window_start end
    returning count, extract(epoch from (window_start + make_interval(secs => ${windowSec}) - now()))::int as retry`);
  const row = rowsOf<{ count: number | string; retry: number | string }>(res)[0];
  const count = Number(row?.count ?? 0);
  return { ok: count <= limit, count, retryAfter: Math.max(1, Number(row?.retry ?? windowSec)) };
}

export async function clearRateLimit(db: Db, key: string) {
  await db.execute(sql`delete from rate_limits where key = ${key}`);
}

/** Occasional cleanup of old windows (called lazily, cheap). */
export async function pruneRateLimits(db: Db) {
  if (Math.random() > 0.02) return;
  await db.execute(sql`delete from rate_limits where window_start < now() - interval '1 day'`);
}

// ---- HMAC signing (derived keys; APP_ENCRYPTION_KEY itself is never shared or rotated) ----
async function hmacKey(raw: Uint8Array) {
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

/** Purpose-bound subkey: HMAC(APP_ENCRYPTION_KEY, label). */
export async function deriveKey(appKey: string | undefined, label: string): Promise<Uint8Array> {
  if (!appKey) throw new Error("APP_ENCRYPTION_KEY is not configured");
  const k = await hmacKey(unb64(appKey));
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(label)));
}

export async function hmac(key: Uint8Array, msg: string) {
  return b64url(await crypto.subtle.sign("HMAC", await hmacKey(key), enc.encode(msg)));
}

export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Shared with the vellum-content Worker (CI stores it there as CONTENT_SIGNING_KEY). */
export const CONTENT_KEY_LABEL = "vellum-content-signing-v1";
export async function contentSigningKey(appKey: string | undefined) {
  return deriveKey(appKey, CONTENT_KEY_LABEL);
}

/** Short-lived signed URL on the content origin for an uploaded HTML deck. */
export async function signedContentUrl(env: AppEnv["Bindings"], uploadId: string, ttlSec = 6 * 3600) {
  const origin = (env.CONTENT_ORIGIN ?? "").replace(/\/$/, "");
  if (!origin) return null;
  const exp = Math.floor(Date.now() / 1000 / 600) * 600 + ttlSec; // 10-minute buckets keep URLs cacheable
  const sig = await hmac(await contentSigningKey(env.APP_ENCRYPTION_KEY), `${uploadId}.${exp}`);
  return `${origin}/s/${uploadId}/${exp}/${sig}/index.html`;
}

export async function audit(c: Context<AppEnv>, action: string, target: { userId?: string | null; email?: string; id?: string | null }, meta: Record<string, unknown> = {}) {
  const actor = c.var.impersonator ?? c.var.user;
  await c.var.db.insert(schema.auditLog).values({
    actorId: actor?.id ?? null, actorEmail: actor?.email ?? "", action,
    targetUserId: target.userId ?? null, targetEmail: target.email ?? "", targetId: target.id ?? null, meta, ip: clientIp(c),
  });
}
