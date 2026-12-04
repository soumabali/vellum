// Installs (or upgrades) asset packs and the layout/motion registries into the database.
// Usage: npm run packs:install            -> every pack under ./packs
//        npm run packs:install -- path/to/manifest.json   -> a single third-party pack
// A pack manifest: { id, name, version, license, homepage, kinds[], assets: [{ name, kind, tags[], payload }] }
// New packs need no code changes: the renderer resolves "<pack>:<name>" ids from the assets table.
import fs from "node:fs";
import path from "node:path";
import { connect } from "./db.mjs";

const sql = connect();
const featured = new Set(JSON.parse(fs.readFileSync("packs/featured-icons.json", "utf8")));
const args = process.argv.slice(2);
const manifests = args.length
  ? args
  : fs.readdirSync("packs").map((d) => path.join("packs", d, "manifest.json")).filter((f) => fs.existsSync(f));

for (const file of manifests) {
  const m = JSON.parse(fs.readFileSync(file, "utf8"));
  await sql`insert into asset_packs (id, name, version, license, homepage, kinds)
    values (${m.id}, ${m.name}, ${m.version}, ${m.license}, ${m.homepage ?? null}, ${sql.json(m.kinds ?? [])})
    on conflict (id) do update set name = excluded.name, version = excluded.version, license = excluded.license,
      homepage = excluded.homepage, kinds = excluded.kinds`;
  const rows = m.assets.map((a) => ({
    id: `${m.id}:${a.name}`, pack_id: m.id, kind: a.kind, name: a.name, tags: a.tags ?? [], payload: a.payload ?? null,
    r2_key: a.r2Key ?? null, featured: a.kind !== "icon" ? true : (m.id === "ph" && featured.has(a.name)),
  }));
  for (let i = 0; i < rows.length; i += 400) {
    const chunk = rows.slice(i, i + 400);
    await sql`insert into assets ${sql(chunk.map((r) => ({ ...r, tags: sql.json(r.tags), payload: r.payload ? sql.json(r.payload) : null })))}
      on conflict (id) do update set kind = excluded.kind, name = excluded.name, tags = excluded.tags,
        payload = excluded.payload, r2_key = excluded.r2_key, featured = excluded.featured`;
  }
  console.log(`installed ${m.id} (${rows.length} assets)`);
}

if (!args.length) {
  const layouts = JSON.parse(fs.readFileSync("src/shared/registry/layouts.json", "utf8"));
  for (const [i, l] of layouts.entries()) {
    await sql`insert into layouts (id, name, description, fields, sort_order) values (${l.id}, ${l.name}, ${l.description}, ${sql.json(l.fields)}, ${i})
      on conflict (id) do update set name = excluded.name, description = excluded.description, fields = excluded.fields, sort_order = excluded.sort_order`;
  }
  const motion = JSON.parse(fs.readFileSync("src/shared/registry/motion.json", "utf8"));
  for (const [i, p] of motion.entries()) {
    await sql`insert into motion_presets (id, name, description, config, sort_order) values (${p.id}, ${p.name}, ${p.description}, ${sql.json(p.config)}, ${i})
      on conflict (id) do update set name = excluded.name, description = excluded.description, config = excluded.config, sort_order = excluded.sort_order`;
  }
  console.log(`registries: ${layouts.length} layouts, ${motion.length} motion presets`);
}
await sql.end();
