import { drizzle as drizzlePostgres, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { drizzle as drizzleNeon } from "drizzle-orm/neon-http";
import { neon } from "@neondatabase/serverless";
import postgres from "postgres";
import * as schema from "./schema";
import type { Env } from "../env";

/** Neon hosts are reached over HTTPS from Workers. Local Postgres and Hyperdrive stay on postgres.js TCP. */
function isNeonUrl(url: string) {
  try {
    return new URL(url).hostname.endsWith(".neon.tech");
  } catch {
    return false;
  }
}

const noopEnd = async (_opts?: { timeout?: number }) => {};

export type Db = PostgresJsDatabase<typeof schema>;
type DbHandle = { db: Db; client: { end: (opts?: { timeout?: number }) => Promise<void> } };

/**
 * One short-lived connection per request (Workers cannot share sockets across requests).
 * Local: plain Postgres over TCP. Production Neon: the pooled DATABASE_URL via Neon's HTTP
 * driver (Cloudflare Workers sockets + starttls to Neon can fail). Hyperdrive, when bound,
 * is preferred and uses postgres.js over the Hyperdrive connection string.
 */
export function createDb(env: Env): DbHandle {
  const url = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");

  if (!env.HYPERDRIVE && isNeonUrl(url)) {
    const sql = neon(url);
    return { db: drizzleNeon(sql, { schema }) as unknown as Db, client: { end: noopEnd } };
  }

  const client = postgres(url, { max: 1, fetch_types: false, prepare: !!env.HYPERDRIVE, onnotice: () => {} });
  return { db: drizzlePostgres(client, { schema }), client };
}
export { schema };
