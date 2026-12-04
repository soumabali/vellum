// Applies ./drizzle migrations to DATABASE_URL (local Postgres or Neon).
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { connect } from "./db.mjs";
const sql = connect();
await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
console.log("migrations applied");
await sql.end();
