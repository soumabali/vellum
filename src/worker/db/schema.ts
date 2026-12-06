import { sql } from "drizzle-orm";
import {
  pgTable, pgEnum, uuid, text, timestamp, boolean, jsonb, integer, uniqueIndex, index
} from "drizzle-orm/pg-core";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const userRole = pgEnum("user_role", ["user", "admin"]);
// "deleted" is not a stored status: soft delete sets presentations.deleted_at (restore keeps the previous status).
export const presentationStatus = pgEnum("presentation_status", ["draft", "public", "password"]);
export const messageRole = pgEnum("message_role", ["user", "assistant", "system", "summary"]);
// Extensible on purpose: add a value with a migration (ALTER TYPE ... ADD VALUE) when a new kind ships.
export const assetKind = pgEnum("asset_kind", ["icon", "illustration", "chart", "animation", "pattern", "font", "sound", "image", "logo"]);

// ---------- identity ----------
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  name: text("name").notNull().default(""),
  passwordHash: text("password_hash"), // null for OAuth-only accounts
  role: userRole("role").notNull().default("user"),
  isActive: boolean("is_active").notNull().default(true),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  // UI theme preference: dark | light | system. NULL = never chosen on the server (the device's own choice is used and then synced up).
  themePref: text("theme_pref"),
  ...timestamps,
}, (t) => [uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`)]);

export const oauthAccounts = pgTable("oauth_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(), // "google" later
  providerUserId: text("provider_user_id").notNull(),
  email: text("email"),
  ...timestamps,
}, (t) => [
  uniqueIndex("oauth_provider_uq").on(t.provider, t.providerUserId),
  index("oauth_user_idx").on(t.userId),
]);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // sha256(token) hex; the raw token only lives in the cookie
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  userAgent: text("user_agent"),
  // Impersonation sessions: userId is the viewed user, impersonatorId the admin. Always read-only, 30 minutes.
  impersonatorId: uuid("impersonator_id").references(() => users.id, { onDelete: "cascade" }),
  readOnly: boolean("read_only").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("sessions_user_idx").on(t.userId)]);

/** Admin actions (impersonation, role changes, disable, password resets, promotions). Append-only. */
export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  actorEmail: text("actor_email").notNull().default(""),
  action: text("action").notNull(),
  targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "set null" }),
  targetEmail: text("target_email").notNull().default(""),
  targetId: text("target_id"),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  ip: text("ip"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("audit_created_idx").on(t.createdAt)]);

/** Fixed-window counters for sign-in, registration and deck-password attempts. */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull().defaultNow(),
});

// Per-user OpenAI-compatible provider settings. One row per user for now; becomes many later
// (drop the unique index, add a "label"/"is_default") without changing the concept.
export const aiSettings = pgTable("ai_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  model: text("model").notNull(),
  baseUrl: text("base_url").notNull(),
  tokenCiphertext: text("token_ciphertext"),
  tokenLast4: text("token_last4"),
  apiMode: text("api_mode").notNull().default("chat_completions"), // chat_completions | responses
  capabilities: jsonb("capabilities").$type<Record<string, unknown>>().notNull().default({}),
  lastTestedAt: timestamp("last_tested_at", { withTimezone: true }),
  lastTestOk: boolean("last_test_ok"),
  ...timestamps,
}, (t) => [uniqueIndex("ai_settings_user_uq").on(t.userId)]);

// ---------- design systems ----------
export const designSystems = pgTable("design_systems", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  tokens: jsonb("tokens").$type<Record<string, unknown>>().notNull(),
  tokensVersion: integer("tokens_version").notNull().default(1),
  visibility: text("visibility").notNull().default("private"), // private | global (admin promotes)
  source: text("source").notNull().default("manual"), // manual | ingest
  rules: jsonb("rules").$type<Record<string, unknown>>().notNull().default({}), // inferred typography/layout rules, do/don't
  // Versions (design_system_versions). The row's tokens/name/description/rules are always the ACTIVE version; new decks use it.
  // MCP edits land as a draft version until the owner activates it in the app.
  activeVersion: integer("active_version").notNull().default(1),
  draftVersion: integer("draft_version"),
  origin: text("origin").notNull().default("app"), // app | mcp (created from an MCP client)
  // Admin "Make global" makes a Vellum-owned copy (vellumOwned, visibility global, templateSourceId = original).
  vellumOwned: boolean("vellum_owned").notNull().default(false),
  templateSourceId: uuid("template_source_id"),
  // Set on the owner's original when an admin copied it as a Vellum template (badge in the app).
  templateUsedAt: timestamp("template_used_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }), // soft delete (trash, 30 days)
  ...timestamps,
}, (t) => [index("design_systems_user_idx").on(t.userId), index("design_systems_deleted_idx").on(t.deletedAt)]);

/** Full history of a design system. Never edited after insert; restore copies an old version into a new one. */
export const designSystemVersions = pgTable("design_system_versions", {
  id: uuid("id").primaryKey().defaultRandom(),
  designSystemId: uuid("design_system_id").notNull().references(() => designSystems.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  version: integer("version").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  tokens: jsonb("tokens").$type<Record<string, unknown>>().notNull(),
  rules: jsonb("rules").$type<Record<string, unknown>>().notNull().default({}),
  source: text("source").notNull(), // backfill | create | app | mcp | restore | ingest | template
  createdBy: text("created_by").notNull().default(""), // e.g. MCP client name
  note: text("note").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("ds_versions_uq").on(t.designSystemId, t.version), index("ds_versions_user_idx").on(t.userId)]);

export const designSystemAssets = pgTable("design_system_assets", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  designSystemId: uuid("design_system_id").references(() => designSystems.id, { onDelete: "set null" }),
  kind: text("kind").notNull(), // logo_light | logo_dark | font | texture | image ...
  r2Key: text("r2_key").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull().default(0),
  name: text("name").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("ds_assets_user_idx").on(t.userId), index("ds_assets_ds_idx").on(t.designSystemId)]);

// ---------- presentations ----------
export const presentations = pgTable("presentations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  // Source system is informational only; the snapshot below is what renders.
  designSystemId: uuid("design_system_id").references(() => designSystems.id, { onDelete: "set null" }),
  designSnapshot: jsonb("design_snapshot").$type<Record<string, unknown>>().notNull(),
  // Design system version the snapshot came from (rules for the AI are read from that version). Null on decks made
  // before PT-13: inferred as the newest version created before the deck.
  designVersion: integer("design_version"),
  title: text("title").notNull(),
  slug: text("slug").notNull(),
  status: presentationStatus("status").notNull().default("draft"),
  schemaVersion: integer("schema_version").notNull().default(1),
  document: jsonb("document").$type<Record<string, unknown>>().notNull(),
  revision: integer("revision").notNull().default(0), // current revision pointer (undo/redo)
  chatSummary: text("chat_summary").notNull().default(""),
  summarizedThroughSeq: integer("summarized_through_seq").notNull().default(0),
  // Published HTML lives in R2; no FK cascades ever delete objects there.
  publishedKey: text("published_key"),
  publishedRevision: integer("published_revision"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  // Public URL is /p/{slug}; new slugs are "{name}-{shortId}". shortId is random and never changes.
  shortId: text("short_id"),
  description: text("description").notNull().default(""),
  passwordHash: text("password_hash"),
  passwordVersion: integer("password_version").notNull().default(0), // bump invalidates unlock cookies
  deletedAt: timestamp("deleted_at", { withTimezone: true }), // soft delete (trash, 30 days)
  sourceKind: text("source_kind").notNull().default("vellum"), // vellum | html (uploaded, served from the content origin)
  uploadId: uuid("upload_id"),
  ...timestamps,
}, (t) => [uniqueIndex("presentations_slug_uq").on(t.slug), uniqueIndex("presentations_short_id_uq").on(t.shortId), index("presentations_user_idx").on(t.userId)]);

/** Old slugs keep working after a rename (301 to the current slug). */
export const slugRedirects = pgTable("slug_redirects", {
  slug: text("slug").primaryKey(),
  presentationId: uuid("presentation_id").notNull().references(() => presentations.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** An uploaded HTML deck: original as-is plus extracted assets in R2 (uploads/{userId}/{id}/...). */
export const uploads = pgTable("uploads", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  size: integer("size").notNull(),
  originalKey: text("original_key").notNull(),
  servedKey: text("served_key").notNull(), // index.html with data: URIs moved to assets/
  assets: jsonb("assets").$type<{ path: string; size: number; mime: string }[]>().notNull().default([]),
  extracted: jsonb("extracted").$type<Record<string, unknown>>().notNull().default({}), // deterministic CSS extraction (no deck text)
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("uploads_user_idx").on(t.userId)]);

/** Design-system proposal from an upload; the user previews and approves before a design system is saved. */
export const designIngests = pgTable("design_ingests", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  uploadId: uuid("upload_id").notNull().references(() => uploads.id, { onDelete: "cascade" }),
  status: text("status").notNull().default("pending"), // pending | approved | discarded
  proposal: jsonb("proposal").$type<Record<string, unknown>>().notNull(), // { name, description, tokens, rules }
  aiUsed: boolean("ai_used").notNull().default(false),
  designSystemId: uuid("design_system_id").references(() => designSystems.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("ingests_user_idx").on(t.userId)]);

/** One per ingest, any user: design patterns only (never deck content). Basis for a future knowledge base. */
export const insightNotes = pgTable("insight_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  ingestId: uuid("ingest_id").references(() => designIngests.id, { onDelete: "set null" }),
  userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  summary: text("summary").notNull().default(""),
  strengths: jsonb("strengths").$type<string[]>().notNull().default([]),
  components: jsonb("components").$type<string[]>().notNull().default([]),
  layoutPatterns: jsonb("layout_patterns").$type<string[]>().notNull().default([]),
  qualityScore: integer("quality_score").notNull().default(0),
  palette: jsonb("palette").$type<string[]>().notNull().default([]),
  fonts: jsonb("fonts").$type<string[]>().notNull().default([]),
  source: text("source").notNull().default("heuristic"), // heuristic | ai
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("insights_created_idx").on(t.createdAt)]);

export const presentationRevisions = pgTable("presentation_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  presentationId: uuid("presentation_id").notNull().references(() => presentations.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull(),
  document: jsonb("document").$type<Record<string, unknown>>().notNull(),
  designSnapshot: jsonb("design_snapshot").$type<Record<string, unknown>>().notNull(),
  designVersion: integer("design_version"), // copy of presentations.design_version at this revision (undo restores it)
  source: text("source").notNull(), // create | ai | manual | restore
  label: text("label").notNull().default(""),
  patch: jsonb("patch").$type<unknown>(),
  messageId: uuid("message_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("revisions_pres_rev_uq").on(t.presentationId, t.revision), index("revisions_user_idx").on(t.userId)]);

export const presentationMessages = pgTable("presentation_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  presentationId: uuid("presentation_id").notNull().references(() => presentations.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),
  role: messageRole("role").notNull(),
  content: text("content").notNull(),
  // e.g. { revision, ops, usage, fileIds, activeSlideIds, error }
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("messages_pres_seq_uq").on(t.presentationId, t.seq), index("messages_user_idx").on(t.userId)]);

// Files attached to a presentation chat. Text is extracted once; the model reads slices via a tool.
export const presentationFiles = pgTable("presentation_files", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  presentationId: uuid("presentation_id").notNull().references(() => presentations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  r2Key: text("r2_key").notNull(),
  extractedText: text("extracted_text"),
  charCount: integer("char_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("files_pres_idx").on(t.presentationId), index("files_user_idx").on(t.userId)]);

// ---------- registries (installable, not hardcoded) ----------
export const assetPacks = pgTable("asset_packs", {
  id: text("id").primaryKey(), // short prefix used in asset ids, e.g. "ph", "lu", "ua"
  name: text("name").notNull(),
  version: text("version").notNull(),
  license: text("license").notNull(),
  homepage: text("homepage"),
  kinds: jsonb("kinds").$type<string[]>().notNull().default([]),
  enabled: boolean("enabled").notNull().default(true),
  ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "cascade" }), // null = global pack
  installedAt: timestamp("installed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const assets = pgTable("assets", {
  id: text("id").primaryKey(), // "<pack>:<name>"
  packId: text("pack_id").notNull().references(() => assetPacks.id, { onDelete: "cascade" }),
  kind: assetKind("kind").notNull(),
  name: text("name").notNull(),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  // Small assets inline (SVG paths, Lottie JSON); large ones point at R2.
  payload: jsonb("payload").$type<Record<string, unknown>>(),
  r2Key: text("r2_key"),
  featured: boolean("featured").notNull().default(false), // included in the compact model catalog
}, (t) => [index("assets_pack_idx").on(t.packId), index("assets_kind_idx").on(t.kind)]);

export const layouts = pgTable("layouts", {
  id: text("id").primaryKey(), // matches a renderer implementation key
  name: text("name").notNull(),
  description: text("description").notNull(),
  fields: jsonb("fields").$type<string[]>().notNull().default([]),
  renderer: text("renderer").notNull().default("builtin"),
  enabled: boolean("enabled").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const motionPresets = pgTable("motion_presets", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  enabled: boolean("enabled").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
});

// ---------- MCP / OAuth ----------
/** OAuth clients: dynamic registration (random id) or a Client ID Metadata Document (id = https URL, cached). */
export const oauthClients = pgTable("oauth_clients", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // dcr | cimd
  name: text("name").notNull().default(""),
  redirectUris: jsonb("redirect_uris").$type<string[]>().notNull().default([]),
  metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Single-use authorization codes (hash only), 10 minutes. */
export const oauthCodes = pgTable("oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
  resource: text("resource").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One per user consent to an OAuth client. Revoking it kills every token issued under it. */
export const mcpGrants = pgTable("mcp_grants", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  clientId: text("client_id").notNull(),
  clientName: text("client_name").notNull().default(""),
  scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
  resource: text("resource").notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("mcp_grants_user_idx").on(t.userId)]);

/** Access, refresh and personal access tokens. Only sha256(token) is stored. */
export const mcpTokens = pgTable("mcp_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull(),
  kind: text("kind").notNull(), // access | refresh | pat
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  grantId: uuid("grant_id").references(() => mcpGrants.id, { onDelete: "cascade" }),
  name: text("name").notNull().default(""),
  scopes: jsonb("scopes").$type<string[]>().notNull().default([]),
  lastFour: text("last_four").notNull().default(""),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("mcp_tokens_hash_uq").on(t.tokenHash), index("mcp_tokens_user_idx").on(t.userId), index("mcp_tokens_grant_idx").on(t.grantId)]);

export type User = typeof users.$inferSelect;
export type Presentation = typeof presentations.$inferSelect;
export type DesignSystem = typeof designSystems.$inferSelect;
