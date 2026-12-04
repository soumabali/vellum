import type { Db } from "./db";
import type { User } from "./db/schema";

export interface Env {
  ASSETS: Fetcher;
  BUCKET: R2Bucket;
  HYPERDRIVE?: Hyperdrive;
  DATABASE_URL?: string;
  APP_ENCRYPTION_KEY?: string;
  APP_NAME?: string;
  REGISTRATION_OPEN?: string;
  BLOCK_KNOWN_CRAWLERS?: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { db: Db; user: User; sessionId: string };
};
