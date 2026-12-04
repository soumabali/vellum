// Zero-dependency local Postgres 17 for development (no Docker needed).
// Data lives in ./.local-pg (gitignored). Stop with Ctrl+C.
// Prefer Docker? Use `docker compose up -d db` instead (see docker-compose.yml).
import EmbeddedPostgres from "embedded-postgres";
import path from "node:path";

const port = Number(process.env.PGPORT ?? 54329);
const pg = new EmbeddedPostgres({
  databaseDir: path.resolve(".local-pg"),
  user: "vellum",
  password: "vellum",
  port,
  persistent: true,
});
try { await pg.initialise(); } catch (e) { if (!/exists/i.test(String(e?.message))) console.log("init:", e?.message ?? e); }
await pg.start();
try { await pg.createDatabase("vellum"); } catch {}
console.log(`Postgres ready: postgres://vellum:vellum@127.0.0.1:${port}/vellum`);
const stop = async () => { await pg.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30);
