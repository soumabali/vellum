import { Hono } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { encryptSecret, decryptSecret } from "../lib/crypto";
import { AiError, testConnection, type AiConfig } from "../ai/adapter";

export const settings = new Hono<AppEnv>();

/** UI theme (dark | light | system), stored on the user so it follows them across devices. Read-only sessions can't change it. */
settings.put("/theme", async (c) => {
  const body = z.object({ theme: z.enum(["dark", "light", "system"]) }).safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Theme must be dark, light or system." }, 400);
  await c.var.db.update(schema.users).set({ themePref: body.data.theme }).where(eq(schema.users.id, c.var.user.id));
  return c.json({ theme: body.data.theme });
});

const view = (s: typeof schema.aiSettings.$inferSelect | undefined) => s
  ? { model: s.model, baseUrl: s.baseUrl, hasToken: !!s.tokenCiphertext, tokenLast4: s.tokenLast4, apiMode: s.apiMode, capabilities: s.capabilities, lastTestedAt: s.lastTestedAt, lastTestOk: s.lastTestOk }
  : null;

settings.get("/ai", async (c) => {
  const [s] = await c.var.db.select().from(schema.aiSettings).where(eq(schema.aiSettings.userId, c.var.user.id)).limit(1);
  return c.json({ settings: view(s) });
});

const Caps = z.object({
  structuredOutputs: z.boolean().optional(), tools: z.boolean().optional(), vision: z.boolean().optional(),
  reasoningEffort: z.string().max(20).nullable().optional(), promptCacheKey: z.boolean().optional(),
  softInputLimit: z.number().int().min(8000).max(1_000_000).optional(), temperature: z.number().min(0).max(2).nullable().optional(),
}).strict();
const Save = z.object({
  model: z.string().trim().min(1).max(120),
  baseUrl: z.string().trim().url().max(300),
  token: z.string().trim().max(500).optional(), // omitted/empty = keep the stored token
  apiMode: z.enum(["chat_completions", "responses"]).default("chat_completions"),
  capabilities: Caps.default({}),
  skipTest: z.boolean().optional(),
});

settings.put("/ai", async (c) => {
  const body = Save.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: body.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, 400);
  const { db, user } = c.var;
  const [existing] = await db.select().from(schema.aiSettings).where(eq(schema.aiSettings.userId, user.id)).limit(1);
  let token = body.data.token || "";
  if (!token && existing?.tokenCiphertext) token = await decryptSecret(existing.tokenCiphertext, c.env.APP_ENCRYPTION_KEY, user.id).catch(() => "");
  if (!token) return c.json({ error: "Enter an API token." }, 400);

  const cfg: AiConfig = { model: body.data.model, baseUrl: body.data.baseUrl, token, apiMode: body.data.apiMode, capabilities: body.data.capabilities };
  let test: { ok: boolean; error?: string; sample?: string } = { ok: true };
  if (!body.data.skipTest) {
    try { const r = await testConnection(cfg); test = { ok: true, sample: r.sample }; }
    catch (e) { test = { ok: false, error: e instanceof AiError ? e.message : `Test failed: ${(e as Error).message}` }; }
    if (!test.ok) return c.json({ error: test.error, test }, 422); // nothing saved when the test fails
  }
  const values = {
    userId: user.id, model: cfg.model, baseUrl: cfg.baseUrl, apiMode: cfg.apiMode, capabilities: cfg.capabilities as Record<string, unknown>,
    tokenCiphertext: await encryptSecret(token, c.env.APP_ENCRYPTION_KEY, user.id), tokenLast4: token.slice(-4),
    lastTestedAt: body.data.skipTest ? null : new Date(), lastTestOk: body.data.skipTest ? null : test.ok, updatedAt: new Date(),
  };
  const [saved] = existing
    ? await db.update(schema.aiSettings).set(values).where(eq(schema.aiSettings.userId, user.id)).returning()
    : await db.insert(schema.aiSettings).values(values).returning();
  return c.json({ settings: view(saved), test });
});

settings.delete("/ai/token", async (c) => {
  await c.var.db.update(schema.aiSettings).set({ tokenCiphertext: null, tokenLast4: null }).where(eq(schema.aiSettings.userId, c.var.user.id));
  return c.json({ ok: true });
});
