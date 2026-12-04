import postgres from "postgres";
import { loadDevVars } from "./env.mjs";
loadDevVars();
export function connect() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set (copy .dev.vars.example to .dev.vars)");
  return postgres(url, { max: 1, onnotice: () => {} });
}
