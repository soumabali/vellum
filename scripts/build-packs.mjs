// Vendors open-source asset packs from node_modules into ./packs (committed) and
// ./public/{fonts,vendor} (served as same-origin static assets; no CDN hotlinks).
// Re-run with `npm run packs:build` after upgrading a pack dependency.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const nm = path.join(root, "node_modules");
const out = (p) => path.join(root, p);
fs.mkdirSync(out("packs"), { recursive: true });
fs.mkdirSync(out("public/fonts"), { recursive: true });
fs.mkdirSync(out("public/vendor"), { recursive: true });

const pkgVersion = (name) => JSON.parse(fs.readFileSync(path.join(nm, name, "package.json"), "utf8")).version;
const innerSvg = (svg) => {
  const m = svg.replace(/<!--[\s\S]*?-->/g, "").match(/<svg[^>]*>([\s\S]*)<\/svg>/);
  return m ? m[1].replace(/\s*\n\s*/g, "").replace(/\s{2,}/g, " ").trim() : "";
};
function writePack(dir, manifest, licenseSrc, extraNotice) {
  const d = out(`packs/${dir}`);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "manifest.json"), JSON.stringify(manifest));
  let lic = fs.readFileSync(licenseSrc, "utf8");
  if (extraNotice) lic = extraNotice + "\n\n" + lic;
  fs.writeFileSync(path.join(d, "LICENSE"), lic);
  console.log(`${dir}: ${manifest.assets.length} assets, ${(fs.statSync(path.join(d, "manifest.json")).size / 1024).toFixed(0)} KB`);
}

// ---------- Phosphor (MIT) ----------
{
  const { icons } = await import(path.join(nm, "@phosphor-icons/core/dist/index.mjs"));
  const base = path.join(nm, "@phosphor-icons/core/assets");
  const assets = [];
  for (const ic of icons) {
    const read = (style, suffix) => {
      const f = path.join(base, style, `${ic.name}${suffix}.svg`);
      return fs.existsSync(f) ? innerSvg(fs.readFileSync(f, "utf8")) : null;
    };
    const regular = read("regular", "");
    if (!regular) continue;
    assets.push({
      name: ic.name,
      kind: "icon",
      tags: [...new Set([...(ic.tags || []), ...(ic.categories || [])])].slice(0, 12),
      payload: { viewBox: "0 0 256 256", mode: "fill", variants: { outline: regular, solid: read("fill", "-fill"), duotone: read("duotone", "-duotone") } },
    });
  }
  writePack("phosphor", { id: "ph", name: "Phosphor Icons", version: pkgVersion("@phosphor-icons/core"), license: "MIT", homepage: "https://phosphoricons.com", kinds: ["icon"], assets }, path.join(nm, "@phosphor-icons/core/LICENSE"));
}

// ---------- Lucide (ISC; copyright notice must be kept) ----------
{
  const dir = path.join(nm, "lucide-static/icons");
  const tags = JSON.parse(fs.readFileSync(path.join(nm, "lucide-static/tags.json"), "utf8"));
  const assets = fs.readdirSync(dir).filter((f) => f.endsWith(".svg")).map((f) => {
    const name = f.replace(/\.svg$/, "");
    return { name, kind: "icon", tags: (tags[name] || []).slice(0, 12), payload: { viewBox: "0 0 24 24", mode: "stroke", variants: { outline: innerSvg(fs.readFileSync(path.join(dir, f), "utf8")) } } };
  });
  writePack("lucide", { id: "lu", name: "Lucide", version: pkgVersion("lucide-static"), license: "ISC", homepage: "https://lucide.dev", kinds: ["icon"], assets }, path.join(nm, "lucide-static/LICENSE"));
}

// ---------- useAnimations (MIT, Lottie animated icons) ----------
{
  const catalog = JSON.parse(fs.readFileSync(path.join(nm, "react-useanimations/catalog.json"), "utf8"));
  const assets = [];
  for (const c of catalog) {
    const f = path.join(nm, "react-useanimations/lib", c.id + ".js");
    if (!fs.existsSync(f)) continue;
    const mod = require(f);
    const data = mod.default?.animationData;
    if (!data) continue;
    assets.push({ name: c.id, kind: "animation", tags: c.keywords || [], payload: { format: "lottie", interaction: c.interaction, animationData: data } });
  }
  writePack("useanimations", { id: "ua", name: "useAnimations", version: pkgVersion("react-useanimations"), license: "MIT", homepage: "https://useanimations.com", kinds: ["animation"], assets }, path.join(nm, "react-useanimations/LICENSE"));
}

// ---------- Chart.js (MIT) as a chart engine pack ----------
{
  fs.copyFileSync(path.join(nm, "chart.js/dist/chart.umd.min.js"), out("public/vendor/chart.umd.min.js"));
  fs.copyFileSync(path.join(nm, "lottie-web/build/player/lottie_light.min.js"), out("public/vendor/lottie_light.min.js"));
  writePack("chartjs", { id: "chartjs", name: "Chart.js engine", version: pkgVersion("chart.js"), license: "MIT", homepage: "https://www.chartjs.org", kinds: ["chart"], assets: [
    { name: "engine", kind: "chart", tags: ["bar", "line", "area", "donut", "hbar"], payload: { script: "/vendor/chart.umd.min.js", types: ["bar", "hbar", "line", "area", "donut"] } },
  ] }, path.join(nm, "chart.js/LICENSE.md"));
  const lottieDir = out("packs/lottie-web");
  fs.mkdirSync(lottieDir, { recursive: true });
  fs.copyFileSync(path.join(nm, "lottie-web/LICENSE.md"), path.join(lottieDir, "LICENSE"));
}

// ---------- Fonts (SIL OFL via Fontsource), self-hosted ----------
{
  const families = [
    ["inter", "Inter", "sans", [400, 500, 600, 700, 800]],
    ["manrope", "Manrope", "sans", [400, 500, 600, 700, 800]],
    ["space-grotesk", "Space Grotesk", "sans", [400, 500, 600, 700]],
    ["sora", "Sora", "sans", [400, 500, 600, 700, 800]],
    ["ibm-plex-sans", "IBM Plex Sans", "sans", [400, 500, 600, 700]],
    ["fraunces", "Fraunces", "serif", [400, 500, 600, 700, 800]],
    ["playfair-display", "Playfair Display", "serif", [400, 500, 600, 700, 800]],
    ["dm-serif-display", "DM Serif Display", "serif", [400]],
    ["instrument-serif", "Instrument Serif", "serif", [400]],
    ["jetbrains-mono", "JetBrains Mono", "mono", [400, 500, 700]],
  ];
  const assets = [];
  for (const [slug, family, category, weights] of families) {
    const files = {};
    for (const w of weights) {
      for (const style of ["normal", "italic"]) {
        const src = path.join(nm, `@fontsource/${slug}/files/${slug}-latin-${w}-${style}.woff2`);
        if (!fs.existsSync(src)) continue;
        const dest = `${slug}-${w}-${style}.woff2`;
        fs.copyFileSync(src, out(`public/fonts/${dest}`));
        files[`${w}${style === "italic" ? "i" : ""}`] = `/fonts/${dest}`;
      }
    }
    assets.push({ name: slug, kind: "font", tags: [category], payload: { family, category, files } });
  }
  const d = out("packs/fonts");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "manifest.json"), JSON.stringify({ id: "font", name: "Self-hosted fonts (Fontsource)", version: "5", license: "OFL-1.1", homepage: "https://fontsource.org", kinds: ["font"], assets }, null, 1));
  fs.writeFileSync(path.join(d, "LICENSE"), "All bundled fonts are licensed under the SIL Open Font License 1.1 (see https://openfontlicense.org).\nFiles are copied from the @fontsource/* npm packages. Families: " + families.map((f) => f[1]).join(", ") + "\n");
  // Small generated module the renderer bundles so it can emit @font-face without a DB hit.
  fs.writeFileSync(out("src/shared/fonts.generated.json"), JSON.stringify(Object.fromEntries(assets.map((a) => [a.payload.family, a.payload])), null, 1));
  console.log(`fonts: ${assets.length} families`);
}
