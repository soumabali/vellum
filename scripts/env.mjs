// Loads .dev.vars (the same file wrangler/vite use for local secrets) into process.env for Node scripts.
import fs from "node:fs";
import path from "node:path";
export function loadDevVars(file = path.resolve(process.cwd(), ".dev.vars")) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
