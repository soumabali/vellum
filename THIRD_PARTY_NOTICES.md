# Third-party assets bundled with Vellum

All assets are vendored into this repository (`packs/`, `public/fonts`, `public/vendor`) and served
from the app's own origin. Published decks never hotlink a CDN.

| Pack | Where | License | Notes |
|---|---|---|---|
| Phosphor Icons (`ph`) | `packs/phosphor/` | MIT | Outline (regular), solid (fill) and duotone variants. |
| Lucide (`lu`) | `packs/lucide/` | ISC | Copyright notice kept in `packs/lucide/LICENSE`, as the license requires. |
| useAnimations (`ua`) | `packs/useanimations/` | MIT | Lottie animated icons. |
| lottie-web (light player) | `public/vendor/lottie_light.min.js`, `packs/lottie-web/LICENSE` | MIT | Loaded only by decks that use an animated icon. |
| Chart.js (`chartjs`) | `public/vendor/chart.umd.min.js`, `packs/chartjs/LICENSE` | MIT | Optional chart engine (`charts.engine = "chartjs"`). The default engine is Vellum's own SVG renderer. |
| Geist (app UI font) | `public/fonts/app/` | SIL OFL 1.1 | From `@fontsource/geist`; licence text in `public/fonts/app/LICENSE-Geist.txt`. App UI only, not offered to decks. |
| Lucide (app UI icons) | `src/client/ui/icons.gen.ts` | ISC | Generated from `lucide-static` by `scripts/gen-ui-icons.mjs`. |
| Fonts via Fontsource | `public/fonts/`, `packs/fonts/LICENSE` | SIL OFL 1.1 | Inter, Manrope, Space Grotesk, Sora, IBM Plex Sans, Fraunces, Playfair Display, DM Serif Display, Instrument Serif, JetBrains Mono. |

Not included on purpose: **unDraw**. Its license does not allow redistributing the illustrations as a pack,
so it is not vendored. Users can upload their own images instead.

Regenerate with `npm run packs:build` after upgrading the source npm packages.
