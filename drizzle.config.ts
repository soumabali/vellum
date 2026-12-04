import { defineConfig } from "drizzle-kit";
import { loadDevVars } from "./scripts/env.mjs";

loadDevVars();
export default defineConfig({
  schema: "./src/worker/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://vellum:vellum@127.0.0.1:54329/vellum" },
});
