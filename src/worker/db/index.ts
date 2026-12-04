import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import type { Env } from "../env";

/**
 * One short-lived connection per request (Workers cannot share sockets across requests).
 * Local: plain Postgres over TCP. Production: Neon via its pooled connection string, or via
 * Hyperdrive when the HYPERDRIVE binding exists. No code change needed to switch.
 */
export function createDb(env: Env) {
  const url = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not configured");
  const client = postgres(url, { max: 1, fetch_types: false, prepare: !!env.HYPERDRIVE, onnotice: () => {} });
  return { db: drizzle(client, { schema }), client };
}
export type Db = ReturnType<typeof createDb>["db"];
export { schema };
