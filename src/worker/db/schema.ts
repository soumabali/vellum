import { sql } from "drizzle-orm";
import {
  pgTable, pgEnum, uuid, text, timestamp, boolean, jsonb, integer, uniqueIndex, index
} from "drizzle-orm/pg-core";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

export const userRole = pgEnum("user_role", ["user", "admin"]);
export const presentationStatus = pgEnum("presentation_status", ["draft", "public"]);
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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("sessions_user_idx").on(t.userId)]);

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
  ...timestamps,
}, (t) => [index("design_systems_user_idx").on(t.userId)]);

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
  ...timestamps,
}, (t) => [uniqueIndex("presentations_slug_uq").on(t.slug), index("presentations_user_idx").on(t.userId)]);

export const presentationRevisions = pgTable("presentation_revisions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  presentationId: uuid("presentation_id").notNull().references(() => presentations.id, { onDelete: "cascade" }),
  revision: integer("revision").notNull(),
  document: jsonb("document").$type<Record<string, unknown>>().notNull(),
  designSnapshot: jsonb("design_snapshot").$type<Record<string, unknown>>().notNull(),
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

export type User = typeof users.$inferSelect;
export type Presentation = typeof presentations.$inferSelect;
export type DesignSystem = typeof designSystems.$inferSelect;
