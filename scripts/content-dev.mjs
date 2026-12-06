// Local content origin: derives CONTENT_SIGNING_KEY from .dev.vars and runs the vellum-content Worker
// on http://127.0.0.1:8795, sharing the app's local R2 state (.wrangler/state).
import { readFileSync, writeFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";

const vars = Object.fromEntries(readFileSync(".dev.vars", "utf8").split("\n").filter((l) => /^\w+=/.test(l)).map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, "")]; }));
const key = createHmac("sha256", Buffer.from(vars.APP_ENCRYPTION_KEY, "base64")).update("vellum-content-signing-v1").digest("base64");
const appOrigins = process.env.APP_ORIGINS ?? "http://127.0.0.1:8787,http://localhost:8787";
writeFileSync(".dev.vars.content", `CONTENT_SIGNING_KEY=${key}\nAPP_ORIGINS=${appOrigins}\n`);
const port = process.env.CONTENT_PORT ?? "8795";
const child = spawn("npx", ["wrangler", "dev", "-c", "wrangler.content.jsonc", "--env-file", ".dev.vars.content", "--port", port, "--ip", "127.0.0.1", "--persist-to", ".wrangler/state"], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 0));
