# Vellum

A personal studio for chat-driven HTML slide presentations with reusable design systems.

You create design systems (colors, type, logo, layout rhythm, motion, chart and icon style), start a
presentation from one, then describe the deck in a chat. The model returns **JSON patches** to a versioned
presentation document; a fixed renderer turns that document into a polished, animated HTML deck. Publish
gives the deck an unlisted public URL that is never meant to be indexed.

Stack: **Hono** (API on Cloudflare Workers) · **React + Vite** (studio) · **Drizzle** (Postgres; Neon in production) ·
**R2** (published HTML, uploads; simulated locally) · OpenAI-compatible AI providers.

---

## Run it locally

Requirements: Node 22+ (tested with Node 24). No Cloudflare or Neon account needed.

```bash
npm install
cp .dev.vars.example .dev.vars
npm run keygen            # paste the output into APP_ENCRYPTION_KEY in .dev.vars

# 1. Postgres (pick one)
npm run db:local          # embedded Postgres 17 on 127.0.0.1:54329, data in ./.local-pg (keep it running)
# or: docker compose up -d db

# 2. Schema + asset/layout/motion registries
npm run db:setup          # = drizzle migrations + install all packs under ./packs

# 3. App (Vite + the real Workers runtime via @cloudflare/vite-plugin)
npm run dev               # http://127.0.0.1:8787
npm run dev:content       # second origin for uploaded HTML: http://127.0.0.1:8795 (add CONTENT_ORIGIN=http://127.0.0.1:8795 to .dev.vars)
```

Open http://127.0.0.1:8787 and create the owner account. **The first account becomes admin.** After that,
registration is open to anyone with email + password (accounts are active immediately, role `user`, no email
verification). Set `REGISTRATION_OPEN="false"` in `wrangler.jsonc` to close it again.

### Using an AI provider

Go to **Settings › AI provider** and enter the model name, base URL and API token of any OpenAI-compatible API
(for example `gpt-6-luna` and `https://api.openai.com/v1`). Saving runs a small test request; if it fails,
nothing is saved and the provider's error is shown. The token is encrypted with `APP_ENCRYPTION_KEY`
(AES-256-GCM), never returned to the browser (only the last 4 characters), never logged and never
included in published HTML.

**No key yet?** Two options:

- In the studio, sending a message shows "AI is not configured" with an **Insert sample deck** button, so
  you can try the renderer, undo, save and publish without any provider.
- Run the bundled mock provider: `npm run mock:openai`, then in Settings use base URL
  `http://127.0.0.1:8788/v1`, model `mock-luna`, token `sk-test-local`. It speaks the real Chat Completions /
  Responses wire format (including function calling), so it exercises the real client code.

### Tests

```bash
npm run mock:openai &      # in another terminal, with npm run dev running
node scripts/e2e-accounts.mjs  # 129 checks: open registration, rate limits, roles, admin, impersonation read-only + expiry,
                               # audit log, draft/public/password/trash, owner-only delete, design-system trash, admin delete-account, unlock cookie, slug redirects, OG meta,
                               # HTML upload + sandbox origin CSP, ingest preview/approve/promote, insight notes, convert
node scripts/e2e-mcp.mjs   # 144 checks: MCP + OAuth 2.1 end to end with the official MCP SDK client (discovery, DCR, PKCE,
                           # consent, tools, strict schemas, drafts/versions, previews + expiry, scopes, revocation, refresh
                           # rotation/reuse, rate limits, impersonation block, least privilege, admin make-global, audit)
node scripts/e2e-pt7.mjs   # 57 checks: per-user theme, duplicate, HTML/PDF export (incl. uploaded decks), always-dark public pages,
                           # server-side scope widening (needs dev + dev:content + mock:openai)
node scripts/e2e-prompt.mjs # long outlines (~9.5k) on the dashboard prompt and studio chat, plus the 50,000 character cap
node scripts/e2e-pt13.mjs  # 33 checks: design-system rules in the AI request, background allowlist + blocked fills (stored + rendered),
                           # consistency report + "Fix these", apply latest design-system version (owner-only, undo/redo)
node scripts/e2e.mjs       # 74 end-to-end checks: auth, settings test, design system, snapshot,
                           # chat create + patch (incl. 9.5k outlines), undo/redo, freeform create/update/reject/repair,
                           # save, publish (no external links, no-JS fallback), noindex, draft privacy
npm run test:unit          # pure checks: every example/showcase slide validates on every preset, repair, fit,
                           # v1 -> v2 migration, deterministic prompt prefix
node scripts/showcase.mjs  # builds + publishes the sample deck (freeform mixed with fixed layouts) on a LOCAL server
python scripts/ui-shots.py <presentationId> <slug> <designSystemId> <outdir>   # Playwright UI walkthrough
npm run typecheck          # (tsc -p tsconfig.worker.json && tsc -p tsconfig.app.json)
```

---

## Environment

| Variable | Where | Purpose |
|---|---|---|
| `DATABASE_URL` | `.dev.vars` / `wrangler secret` | Postgres connection string (local or Neon). |
| `APP_ENCRYPTION_KEY` | `.dev.vars` / `wrangler secret` | 32 random bytes, base64. Encrypts per-user AI tokens. Rotating it means users re-enter tokens. |
| `REGISTRATION_OPEN` | `wrangler.jsonc` vars | Open sign-up unless `"false"` (kill switch; the first account is always allowed). |
| `CONTENT_ORIGIN` | `wrangler.jsonc` vars / `.dev.vars` | Origin of the `vellum-content` Worker that serves uploaded HTML (`https://vellum-content.sudharmika.workers.dev`). |
| `CONTENT_SIGNING_KEY` | `vellum-content` secret (CI) | `HMAC-SHA256(APP_ENCRYPTION_KEY, "vellum-content-signing-v1")`. The content Worker never gets the master key. |
| `BLOCK_KNOWN_CRAWLERS` | `wrangler.jsonc` vars | `"true"` returns 403 to known search/AI crawler user agents (`src/worker/middleware/crawlers.ts`). |
| `BUCKET` | R2 binding | Published decks, uploads. Simulated by Miniflare in `.wrangler/state` locally. |
| `HYPERDRIVE` | optional binding | If present, the DB client uses it instead of `DATABASE_URL`. |

Node scripts (`db:migrate`, `packs:install`) read `.dev.vars` too.

---

## How it works

### Data model (`src/worker/db/schema.ts`, migrations in `drizzle/`)
Multi-user ready from day one, although the MVP is single-user:

- `users` (role `user|admin`, nullable `password_hash` for OAuth-only accounts, `is_active`, `email_verified_at`),
  `oauth_accounts` (unique `provider + provider_user_id`; Google later), `sessions` (DB sessions, token hashed).
- `ai_settings` (1:1 per user: model, base URL, encrypted token, last4, `api_mode`, `capabilities`).
- `design_systems` + `design_system_assets` (R2 keys for logos/textures).
- `presentations` (`design_snapshot`, `document` JSON with `schema_version`, globally unique `slug`,
  `status draft|public`, revision pointer, running `chat_summary`, published key/time),
  `presentation_revisions`, `presentation_messages`, `presentation_files`.
- Registries: `asset_packs` + `assets` (kind enum: icon, illustration, chart, animation, pattern, font, sound, image, logo),
  `layouts`, `motion_presets`.
- Every user-owned row has `user_id` and every query filters by it. Nothing in R2 is deleted by FK cascades.

### Design systems → snapshot
Tokens are validated by `src/shared/tokens.ts` (no free-form CSS). Creating a presentation copies the system's
tokens into `presentations.design_snapshot`. Chat can tweak that copy (`set_tokens`) without touching the shared
system; editing the system later does not change existing decks.

**Design-system rules, limits and presets (PT-13).** Every deck records the design-system version its snapshot came
from (`presentations.design_version`, also stored per revision so undo/restore brings it back; decks made earlier infer
the version that was active when they were created). For every AI call (create, chat edit, regenerate) that version's
rules (do/don't/layout/typography/voice/components) plus the optional `tokens.usage` and `tokens.presets` are sent as a
`<design_system>` system message right after the cached prefix (`src/shared/designUsage.ts`, capped at 6,000 chars; older
turns and extra focus slides are shed first). The block states that it overrides Vellum's house style (background
rhythm, accent-filled focal card), which the system prompt now calls defaults. A design system with no rules and no
usage/presets sends nothing extra and renders byte-identically (golden hashes in `scripts/fixtures/golden-render.json`).

- `tokens.usage` (all optional): `backgrounds` allowlist, `backgroundLimits` (max slides per deck per background),
  `blockedCardFills` (`accent|inverse|chart` solid card fills), and check targets `maxAccentFills`, `maxEqualCards`,
  `maxLayoutRepeats`, `maxWordsPerSlide`, `maxBackgroundKinds`. Backgrounds and fills are enforced after every AI patch
  and again by the renderer (nearest allowed background; solid fill → outline; `two_column` filled → cards).
- `tokens.presets` (all optional): `kpi`, `comparison`, `process`, `timeline`, `callout`, `chart`, `cards` with small
  enumerated knobs. The renderer uses them as defaults only when a slide leaves the field out; item limits are reported by
  the check, never truncated. Presets cannot change diagram internals, per-component font sizes, or add block types.
- Chat `set_tokens` cannot change `usage`/`presets` (only the design system can). MCP `update_design_system` replaces them
  whole and `null` removes them (still as a draft).
- Consistency check (`checkDeck`, deterministic, no AI): background variety vs the allowlist, repeated or adjacent
  layouts, too many equal cards, text density, accent-fill overuse, preset item limits. `GET /api/presentations/:id/consistency`,
  included in the deck payload, shown in the studio ("Design check"); "Fix these with AI" sends a chat edit with
  `fixConsistency: true`, which adds the top issues as `<consistency_report>` and focuses those slides. MCP
  `preview_design_system` returns the same report for the sample deck.
- "Design system vN available" in the studio: `POST /api/presentations/:id/apply-design` (owner only, not while viewing
  as another user) re-snapshots the active version as a new revision; Undo restores the previous tokens and version.
- The validator warns (never errors) when a chart color equals or is close to `colors.text`/`colors.background`, is too
  light/dark for the background, repeats, or when the palette has fewer than 6 colors (c6 wraps to c1).

### Document, patches, revisions
`src/shared/document.ts` defines the document (`schema_version: 2`) and `migrateDocument()`. v2 only adds optional
fields (freeform `blocks`, slide `variant`/`align`/`density`/`cards`/`backgroundImage`, more `background` values), so a
v1 document is already valid; migration just stamps the version. Unknown future versions are rejected. The model returns `{reply, ops[]}` (`set_title`, `add_slide`, `update_slide`, `replace_slide`,
`remove_slide`, `move_slide`, `set_tokens`); `src/shared/patch.ts` validates and applies them as a pure function.
Every successful apply writes a revision; undo/redo move a pointer (no model call). "Save" writes a named checkpoint.

### Layouts and the freeform canvas
Fixed layouts (title, section, content, two_column, image_text, quote, stat, chart, comparison, timeline, closing)
each have **variants** (listed in `src/shared/registry/layouts.json`, e.g. title `orbit|plain|split`, content
`list|cards`, two_column `cards|plain|filled`, image_text `split|full_bleed`, stat `cards|plain`, chart `side|wide`,
comparison `cards|split`, timeline `horizontal|vertical`) plus per-slide `align`, `density`, `cards` style and
`background` (default, surface, accent, inverse, gradient, aurora, dots, grid, image).

The **`freeform`** layout is a 12 x 8 grid canvas of typed blocks (`src/shared/freeform.ts`): heading, text
(body/lead/eyebrow/caption/label), list (bullets/numbered/check/icons/plain), stat (count-up), icon, image, chart,
quote, card (outline/solid/glass/flat container, row or column), badge, button, divider, spacer, shape (blob, ring,
arc, wave, glow, gradient, dots, grid, stripes...), steps (timeline row). Each block has grid placement
(`col,row,w,h`), `align/valign`, `size` (token type scale, never px), `tone` (default, muted, accent, inverse,
surface, soft, c1..c6), `enter` (entrance from the motion preset; `auto` follows the deck preset) and `order`
(stagger). The model never writes HTML/CSS: blocks are data, the renderer owns the markup, every colour/size comes
from the design tokens, and all text is escaped.

Validation is repair-first (`patch.ts`: `repairSlide` -> structure check -> `repairGeometry` in `freeform.ts`).
Layout geometry is never a reason to reject a slide: missing placement is filled in, off-grid blocks are clamped,
overlapping text blocks are resized or moved (cards, images and shapes may still be layered), and text that does not
fit its cells gets free grid space first, then a smaller type size (m -> s -> xs), tighter card padding, and only
as a last resort shortened text. Unknown layout names map to the closest layout, invalid enum values / variants /
unused fields are dropped, over-long strings are truncated at the schema limit. Every change is listed in `repairs`.
Only truly invalid structure (an unknown block type, a response that is not JSON) is an error.

Patches are applied op by op (`applyPatch(..., {lenient: true})`): valid ops land, a failing slide gets targeted
feedback (a compact retry conversation with only that slide's error, up to 3 retries), and a slide that still fails
falls back to a simpler fixed layout with the same words (or keeps the previous slide). One stubborn slide never
fails a whole-deck regenerate. "Regenerate everything / redesign all / semuanya" is recognised (English and
Indonesian) and the model is told to `replace_slide` every slide with a fresh, varied design.

The chat message is a short server-composed sentence ("Redesigned 8 slides.") unless the model's own reply is clean;
technical notes live in a collapsible "Details" under the message.
Manual JSON edits (`PUT /document`) use the same pipeline.

### Composition, balance and visuals (`src/shared/compose.ts`, `autoicon.ts`, `render/infographics.ts`)

Real models place blocks badly (uneven cards, one half of the slide empty, tiny captions in big cards), so the engine
does the composition:

- **`arrange`** (`hero | split | cards | bento`): a freeform slide lists blocks in reading order with no `col/row/w/h`;
  `arrangeBlocks` puts them on equal columns with aligned edges, steps headline type down until the stack fits and
  centres the whole composition vertically. Explicit placement still works (and wins when both are present).
- **`balanceBlocks`** runs after geometry repair *and at render time*, so stored decks improve without a re-run: sibling
  cards get one width, height, row and the same inner type sizes, stacks are re-stacked to equal heights, content
  reaches the shared right margin and a short cluster is centred against a tall one. It is conservative and idempotent.
- **Estimator** (`estimateHeight`) uses measured average glyph widths of the bundled fonts (e.g. Instrument Serif is 30%
  narrower than the old flat 0.5 em), so headings are no longer "grown"/shrunk for no reason; repair floors keep text
  readable (`xl` headings, `s` body).
- **Infographic blocks** (SVG/HTML, token-themed, no JS): `meter` (`ring | gauge | bar | bars | pictogram`) and
  `diagram` (`flow | beforeafter | funnel | pyramid | cycle | hub | pressure | venn | matrix`). Aliases such as `funnel`,
  `gauge` or `progress` as a block type map to them. They size their own type to the block's box.
- **Auto icons**: `withAutoIcons` (render time, never stored) gives cards, list items, bullets, columns and stats
  without an icon a keyword-matched registry icon (English + Indonesian), and adds an icon chip to icon-less cards.
- **Prompt**: the model is told to prefer `arrange`, shown good/bad examples, and must give most slides a visual and
  turn qualitative content into one ("3 forces" -> pressure diagram, "from X to Y" -> beforeafter, process -> flow...).
  The whole-deck regenerate hint repeats this. A short bare "regenerate ulang" (typos included) means the whole deck.

### Renderer (`src/shared/render/`)
Themed by tokens through CSS variables. Built-in SVG charts (bar, horizontal bar, line, area,
donut) animate with CSS; stats count up; slide transitions use the Web Animations API with presets from the motion
registry; element entrances are staggered. `prefers-reduced-motion` disables all of it. A print stylesheet outputs
one slide per page. The deck runtime is inline and dependency-free; Chart.js / Lottie scripts are only included
when a deck uses them.

### Chat context (token budget)
`src/worker/ai/context.ts` + `prompt.ts` + `run.ts` build each request in layers:
1. **Stable system prefix**: renderer contract, full layout catalogue with variants, the freeform block schema +
   two compact example slides, design-direction rules (rhythm, hierarchy, whitespace), compact asset index (names
   only). About 4.2K tokens, byte-identical across requests. The patch JSON schema is sent as `response_format`
   (layout and block types are enums); a `layout_example` tool returns a valid example for any layout id.
   Deterministic, so providers can prompt-cache it (the mock logs "same prefix -> cache hit").
2. **Token snapshot** as compact JSON (not CSS).
3. **Deck outline**: `n, id, layout, one-line summary` for every slide.
4. **Full JSON only for focus slides**: the slide being viewed, slides mentioned by number/id, or all slides when
   asked and small.
5. **Recent turns verbatim** (last 6); older turns folded into a stored running summary after the response.
6. **Files**: uploaded once to R2, text extracted once; requests list files only. The model calls `read_file`
   (paged), `get_slides`, `search_icons` tools when it needs more.
7. **Images**: a screenshot/reference image can be attached to one message as image input. HTML is never sent.
The request is trimmed to stay under `softInputLimit` (default 200K tokens, below gpt-6-luna's 272K 2x-billing line).

### AI adapter (`src/worker/ai/adapter.ts`)
Settings hold only model, base URL and token; behavior lives in `capabilities` and `api_mode`:
- `chat_completions` (default, portable): `response_format: json_schema` (or `json_object`), function tools.
  For gpt-6-luna, set reasoning effort to `none` when using tools on Chat Completions.
- `responses`: `/v1/responses` for tools with reasoning.
Nothing in the code assumes a particular model.

### No indexing
`X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` on every response (the Worker runs first even for static
files), `robots.txt` disallows everything, no sitemap, `<meta name="robots">` in published HTML. "Public" means
unlisted link. `BLOCK_KNOWN_CRAWLERS` is the extension point for hard-blocking crawler user agents.

### Publishing
Publish renders the deck and writes a static snapshot to R2 (`public/<slug>.html`, plus an archive copy per
revision). `/p/<slug>` serves it straight from R2 with a strict CSP; visitors never hit Postgres or the AI provider.
Unpublish removes the public object, so drafts are never reachable. Draft preview requires a session.

---

## Accounts, sharing and uploads

- **Accounts.** Email + password (PBKDF2-SHA256, 100k iterations, WebCrypto). Sign-in is rate-limited per account+IP
  (8 per 15 min) and per IP (40 per 15 min); registration per IP (5 per hour); counters live in Postgres
  (`rate_limits`). No Turnstile (it needs dashboard-issued keys); no email verification; no Google sign-in.
  Each user stores their own AI token (AES-GCM with `APP_ENCRYPTION_KEY`). Users can delete their own account in Settings › General.
- **Admin** (`/admin`): user search, enable/disable (signs the user out), role change, reset password (one-time
  temporary password), **View as** (impersonation): separate `vellum_imp` cookie, 30 minutes, read-only (every
  non-GET API call returns 403 `read_only`), admins cannot be impersonated, a banner shows "Viewing as …".
  All of it lands in `audit_log` (Audit tab). Insights and global design systems have their own tabs. An admin can **Delete account** for a non-admin user (row kebab; hidden for other admins and themselves). The kit confirm dialog requires typing the user's email and shows how many presentations and design systems will be removed. The server reuses the self-delete cleanup (decks, design systems, chat, uploads, sessions, MCP grants/PATs); Vellum template copies owned by the promoting admin stay; public slugs 404. Admins and self-delete via this endpoint return 403; impersonation is 403 `read_only`. Rate-limited (10 / 15 min per admin). Audit action `user.delete` records the actor, target email and counts. Self-delete remains in Settings › General.
- **Status.** `draft` (owner only; others get 404), `public`, `password` (server-rendered unlock form, PBKDF2 hash,
  10 attempts per 15 min per IP+deck, signed `vp_{shortid}` cookie bound to `password_version`, so changing the
  password logs everyone out), `deleted` (Trash for 30 days, restore as draft, purge on next list). Only the owner can move a deck to Trash or delete it forever (admins and other users get 404; impersonation is 403). Delete is in the presentation card/list kebab and the studio menu, hidden during “View as”.
- **URLs.** `/p/{name}-{shortid}`; the 10-char short id is random and never changes. Renames store the old slug in
  `slug_redirects` (301). Any name with the right short id also redirects. Decks created before PT-6 keep their slug.
- **Share previews.** `og:title`, `og:description`, `og:url`, `twitter:card=summary` injected into every `/p/` page
  (HTMLRewriter into the static snapshot). Password decks show only the title + "Protected". No OG image yet.
  `noindex` everywhere: meta tag, `X-Robots-Tag`, `robots.txt`, on both origins.
- **HTML upload** (`/import`). The original is stored as-is (`uploads/{user}/{id}/original.html`); a served copy
  moves inline `data:` URIs over 2 KB and side files into `content/{id}/assets/`. Limits: HTML 10 MB, asset 5 MB,
  25 MB total, 200 assets, 30 uploads/hour. Uploaded HTML is **only** served by the `vellum-content` Worker
  (`src/content/index.ts`, `wrangler.content.jsonc`) via short-lived HMAC-signed URLs, with
  `CSP: sandbox allow-scripts …` (no `allow-same-origin`), `frame-ancestors` = the app, `connect-src 'self'`,
  `form-action 'none'`, and inside `<iframe sandbox="allow-scripts allow-popups">`. Uploaded decks use the same
  status / slug / password flow. **Convert to Vellum format** sends the text of each section to the user's own AI
  provider as an attached file and rebuilds native slides.
- **Design-system ingest.** `src/shared/ingest.ts` extracts colors (by role, CSS vars resolved), fonts (incl. Google
  Fonts links), type scale, weights, tracking, spacing, radius, shadows, grid/flex patterns, libraries and class
  vocabulary, never text. A heuristic maps it to Vellum tokens; if the user has an AI token, the model names the
  system, adjusts tokens and writes rules (typography, layout, do/don't). The user previews (sample deck in the
  proposed tokens + the original) and approves. Saved systems are private; an admin can promote one to global
  (read-only for others, usable for new decks). The owner can move a system to Trash for 30 days (card/list kebab and the editor menu; hidden for non-owners, global templates, and during “View as”). Existing decks keep their snapshot and still render. Deleted systems disappear from pickers, lists, the admin list, and MCP. A promoted Vellum template copy is independent and stays. Permanent delete is only from Trash; leftover trash is purged after 30 days. There is no MCP delete tool.
- **Insight notes.** Every ingest by any user writes `insight_notes` (summary, strengths, components, layout
  patterns, palette, fonts, quality score): design patterns only.

## Stubbed vs real

| Area | Status |
|---|---|
| Email/password auth, open registration, rate limits, DB sessions, roles | Real |
| Google OAuth, email verification, Turnstile | Not built (out of scope) |
| Design system CRUD, logo upload to R2, live preview | Real |
| Presentation snapshot, JSON document, patches, revisions, undo/redo, save | Real |
| OpenAI-compatible client (Chat Completions + Responses), settings test, encrypted token | Real; verified against the bundled mock, not yet against a live provider key |
| Context layering, running summary, file tools, image input | Real |
| File attachments | Text formats only (.txt/.md/.csv/.json/.yaml). PDF/DOCX extraction is a TODO |
| Asset packs: Phosphor, Lucide, useAnimations, Chart.js, fonts | Vendored + installed into the registry |
| LottieFiles generative-icons, Apache ECharts | Not included yet; install as new packs (see below) |
| Sound | Valid asset kind; no UI or renderer support yet |
| Admin UI, impersonation, audit log, insights | Real |
| OG images | Not built (text-only meta + `twitter:card=summary`) |

### Adding an asset pack
Write a manifest `{ id, name, version, license, homepage, kinds, assets: [{ name, kind, tags, payload }] }` and run
`npm run packs:install -- path/to/manifest.json`. Icons are referenced as `<pack>:<name>` (or bare names resolved
against the deck's icon pack). See `scripts/build-packs.mjs` for how the bundled packs are produced.

---

## Deploy (GitHub Actions → Cloudflare Workers + Neon)

Production is `https://vellum.<subdomain>.workers.dev` (workers.dev is enabled in `wrangler.jsonc`).
Every push to `main`, or a manual **Actions → Deploy → Run workflow**, runs
`.github/workflows/deploy.yml`:

1. `npm ci`, typecheck, and `vite build`
2. If `DATABASE_URL` and the other production secrets are set: `npm run db:setup` (Drizzle migrations + pack/layout/motion registries) against Neon
3. `wrangler deploy`, then `wrangler secret bulk` so the Worker runtime gets `DATABASE_URL` and `APP_ENCRYPTION_KEY`

If `DATABASE_URL` (or another required secret) is missing, the workflow still builds, then **skips migrate and deploy** with a clear message and leaves production unchanged. Hyperdrive is optional and not required. The Worker talks to Neon over HTTPS (`@neondatabase/serverless` + `sslmode=require` on the pooled `DATABASE_URL`). Local Postgres and an optional Hyperdrive binding still use postgres.js over TCP.

### GitHub Actions secrets

Set these on the repo (`gh secret set <NAME> --repo soumabali/vellum` or **Settings → Secrets and variables → Actions**). Never commit them.

| Secret | Purpose |
|---|---|
| `DATABASE_URL` | Neon **pooled** connection string with `sslmode=require` |
| `APP_ENCRYPTION_KEY` | 32 random bytes, base64 (`npm run keygen`). Keep this stable; rotating it makes stored AI tokens unreadable. |
| `CLOUDFLARE_API_TOKEN` | Token with Workers Scripts Edit, Workers R2 Storage Edit, and Account Settings Read |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID |

Worker runtime secrets are synced from the GitHub secrets on each successful deploy. They are not read from the repo.

### One-time Cloudflare setup

- R2 bucket `vellum-media` (binding `BUCKET` in `wrangler.jsonc`): `wrangler r2 bucket create vellum-media`
- Optional later: uncomment the Hyperdrive binding; the DB client uses it automatically when present
- Optional later: a custom domain via `wrangler.jsonc` routes

### Manual deploy

```bash
npm run db:setup          # needs DATABASE_URL in the environment or .dev.vars
npm run deploy            # vite build && wrangler deploy
npx wrangler secret put DATABASE_URL
npx wrangler secret put APP_ENCRYPTION_KEY
```

The first account created on a fresh database becomes admin, and registration then closes (`REGISTRATION_OPEN` in `wrangler.jsonc`).

### Google sign-in

Create an OAuth client, store `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` as secrets, implement
`/api/auth/google/start` + `/callback` in `src/worker/routes/auth.ts` (upsert `oauth_accounts`, link by verified
email, `createSession`), and enable the button in `src/client/pages/Auth.tsx`.

## Duplicate and export

Owner only, no AI tokens, blocked while impersonating.

- `POST /api/presentations/:id/duplicate`: new draft titled "<title> (copy)", new slug/short id, no password, revisions restart at the current content (one `create` revision), design snapshot copied. Uploaded-HTML decks also copy the original, served copy and every asset in R2 under a new upload id. Not copied: chat messages, running summary, attached context files, design-system ingests.
- `GET /api/presentations/:id/export/html`: one self-contained `.html` (fonts and images inlined as data URIs; public https images are fetched best-effort with short timeouts and size caps, private/internal hosts are never fetched, failures stay linked). Uploaded decks export their stored copy with every uploaded asset re-inlined.
- `GET /api/presentations/:id/export/pdf`: the same file plus an auto-print script, served under a sandboxed CSP. The deck's print stylesheet gives one 1920x1080 (16:9) slide per page; the browser's print dialog produces the PDF. Not offered for uploaded-HTML decks (no known slide structure).
- A single export is capped at 60 MB.

## MCP server (ChatGPT, Claude, Cursor)

Each user can build and refine **their own** design systems from an MCP client, using Vellum's design guidelines; previews are rendered by the real renderer.

- **Endpoint:** `POST https://<host>/mcp`, Streamable HTTP (stateless, JSON responses, no session ids; GET/DELETE → 405). Protocol versions 2024-11-05 … 2025-11-25. The legacy HTTP+SSE transport is not offered.
- **Auth:** OAuth 2.1 authorization code + PKCE (S256 only), public clients. Discovery: `/.well-known/oauth-protected-resource[/mcp]` (resource = `https://<host>/mcp`) and `/.well-known/oauth-authorization-server` (issuer = origin, `iss` on every redirect, DCR at `/oauth/register`; Client ID Metadata Documents are accepted but not advertised (ChatGPT's document refuses Worker fetches with 403, and advertising CIMD would make ChatGPT skip DCR), token `/oauth/token`, revoke `/oauth/revoke`). The `resource` parameter is checked on authorize and token requests and bound to the grant. Unauthenticated calls get `401` + `WWW-Authenticate: Bearer resource_metadata=…`.
- **Consent:** `/oauth/authorize` is an SPA page (sign in with the normal Vellum account, then Allow/Cancel; the user can narrow to read-only). Blocked while impersonating. It states that admins can see design systems.
- **Tokens:** opaque, only `sha256` stored. Access 1 h (`vlm_at_…`), refresh 30 days with rotation and reuse detection (`vlm_rt_…`), personal access tokens (`vlm_pat_…`, 7/30/90/365 days, shown once) from Settings › MCP (`/settings/mcp`). Scopes: `design_systems:read`, `design_systems:write`. Revoking a grant kills its tokens. Disabled users' tokens stop working.
- **Least privilege:** every tool filters `user_id = token user AND vellum_owned = false`. No admin powers via MCP (admins only see their own systems there).
- **Tools:** `get_guidelines`, `list_design_systems`, `get_design_system`, `list_versions`, `create_design_system`, `update_design_system`, `validate_design_system`, `preview_design_system`, `list_insights` (anonymised aggregates), `search`, `fetch`. Read tools carry `readOnlyHint: true`. Resources `vellum://guidelines[/topic]`, prompt `build_design_system`. Guidelines come from `src/shared/guidelines.ts` (registries + curated text, never internal prompts).
- **Schemas & limits:** strict zod schemas (`src/shared/dsSchema.ts`) → JSON Schema with `additionalProperties: false`; hex colors, enums and numeric ranges only; logo URLs can't be set; fonts mapped to installed families (`closestFont`, reported in `notes`); rules lists ≤ 12 × 240 chars, ≤ 20 components; 64 KB body; ≤ 100 live design systems per user. Deleted systems are hidden from list/get/search. There is no delete tool.
- **Versions:** `design_system_versions` keeps every version (backfilled v1 for existing rows). The `design_systems` row is always the **active** version. MCP create → v1 active; MCP update → new **draft** version (built on the newest) that decks don't use until the owner activates it in the editor (Activate / Discard / Preview / Restore any version). App saves create active versions.
- **Previews:** `/preview/ds/:id/:exp/:sig` (HMAC with `deriveKey(APP_ENCRYPTION_KEY, "vellum-mcp-preview-v1")` over id + owner + expiry, 30 minutes). Always shows the newest version, `?compare=1` puts it next to the previous one (the active version while a draft is pending). Wrapper has no scripts; slides render in `sandbox="allow-scripts"` frames served with `CSP: sandbox allow-scripts`.
- **Rate limits (per token):** 120 requests/min (HTTP 429 + Retry-After), 30 writes/min, 20 previews/10 min; token endpoint 60/min per IP, registration 20/h per IP.
- **Audit:** `mcp.grant`, `mcp.grant.revoke`, `mcp.pat.create`, `mcp.pat.revoke`, `mcp.denied`, `mcp.tool.<name>` in `audit_log` (Admin › Audit log › filter "MCP").
- **Admin:** Admin › Design systems lists every user's systems (origin, drafts, versions, preview). **Make global** creates a Vellum-owned copy (owned by the acting admin, `vellum_owned`, `template_source_id`); the owner's original gets a "Used as a Vellum template" badge, and their later edits/deletion don't touch the copy.
- **Connect ChatGPT:** ChatGPT (web) › Settings › Apps/Plugins › + › *Add custom MCP server* → name "Vellum", URL `https://<host>/mcp`, authentication OAuth (no client id/secret) → accept the warning → create → sign in to Vellum and Allow. Needs a ChatGPT plan with custom MCP servers (Business/Enterprise/Edu for write actions; Pro read/fetch).
- **Other clients:** any remote-MCP client with OAuth, or `Authorization: Bearer vlm_pat_…`.

## App UI: Intelligent Minimalism v2.0

The studio UI follows Wayan's Intelligent Minimalism v2.0 kit (Obsidian Black, Titanium Graphite, Signal Gold).

- Tokens: `src/client/theme/tokens.json` (canonical, copied from the kit) and `src/client/theme/tokens.css` (runtime mirror). `npm run test:unit` fails if they drift, if `styles.css` uses stray hex colours, or if a token pair drops below WCAG AA.
- Settings is split into sub menus with their own URLs: `/settings/general` (appearance, account, self-delete), `/settings/ai` (AI provider token), `/settings/mcp` (connected apps and personal access tokens). `/settings` redirects to General; the legacy `/settings#mcp` link redirects to `/settings/mcp`. Desktop uses a left sub-nav; mobile uses a horizontal tab row.
- Theme: Dark / Light / System, edited in Settings › General. The choice is stored on the user (`users.theme_pref`, nullable, additive migration `0002`; `PUT /api/settings/theme`), loaded on sign-in and synced on change. `localStorage["vellum-theme"]` stays as the pre-paint fallback applied by an inline script in `index.html`. A null server value means "never chosen": the device's choice is pushed up instead of being overridden. Not applied or synced while impersonating. Chat text size, sidebar state and chat width are device-local (`vellum-pref:*`).
- Public unlock and 404 pages are always dark (they ignore the OS setting). Published decks keep their own design system.
- Studio layout: outline (230px) | preview | chat (400px by default; drag or Left/Right/Home/End on the divider; remembered per device). Below 1024px one panel at a time with an Outline / Preview / Chat switcher.
- Scope selector ("Focus: slide N / whole deck") is only a hint: the server still widens from the wording ("all slides", "semua slide", "seluruh deck", slide numbers...), see `focusSlides` in `src/worker/ai/context.ts`.
- Confirmations use `useConfirm()` (kit dialog), never `window.confirm`. Nothing is stored on the server.
- Generated decks never use app tokens: previews run in sandboxed iframes (uploaded HTML on the content origin) with their own design-system CSS.
- Shared primitives live in `src/client/ui/` (Icon, Logo/Mark, Dialog, StatusPill, ThemeControl, toast). Icons come from Lucide via `node scripts/gen-ui-icons.mjs`.
- Browser checks (local only, needs Chrome): `node scripts/ui-check.mjs <email> <password> <deckId>` covers theme persistence / no flash / OS changes, overflow at 360–1920 px and 200% zoom (including the three Settings routes), Settings sub-nav and redirects, single-panel mobile studio with switcher, outline/stage/chat layout, keyboard + pointer divider, kit confirm dialogs, server theme sync, always-dark public pages, offline HTML export and PDF page count (needs `pdfinfo`), keyboard divider, Shift+Enter, draft persistence, dialog Escape + focus return, accessible names, focus ring and reduced motion.
