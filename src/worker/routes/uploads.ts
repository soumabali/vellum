import { Hono } from "hono";
import { recordCreate } from "../services/dsVersions";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import type { AppEnv } from "../env";
import { schema } from "../db";
import { DesignTokensSchema, normalizeTokens } from "../../shared/tokens";
import { emptyDocument } from "../../shared/document";
import { heuristicInsight, heuristicProposal, type Extracted, type Proposal } from "../../shared/ingest";
import { storeUpload, UploadError } from "../services/uploads";
import { commitRevision, makeSlug, newShortId } from "../services/presentations";
import { AiNotConfigured, loadAiConfig } from "../ai/run";
import { aiIngest } from "../ai/ingest";
import { rateLimit, signedContentUrl } from "../lib/security";

export const uploads = new Hono<AppEnv>();
const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);

/**
 * Create from HTML upload. mode=deck: a presentation that shows the original HTML (sandboxed, other origin).
 * mode=design: only a design-system proposal. mode=both (default): both.
 * Every design ingest also writes an insight note (design patterns only).
 */
uploads.post("/", async (c) => {
  const { db, user } = c.var;
  const rl = await rateLimit(db, `upload:${user.id}`, 30, 3600);
  if (!rl.ok) return c.json({ error: "Upload limit reached (30 per hour)." }, 429);
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: "Send multipart form data." }, 400);
  const file = form.get("file");
  if (!(file instanceof File)) return c.json({ error: "No HTML file." }, 400);
  const side = form.getAll("assets").filter((f): f is File => f instanceof File && f.size > 0);
  const mode = String(form.get("mode") ?? "both");
  if (!["deck", "design", "both"].includes(mode)) return c.json({ error: "Unknown mode" }, 400);
  let stored;
  try { stored = await storeUpload(c.env, db, user.id, file, side); }
  catch (e) { if (e instanceof UploadError) return c.json({ error: e.message }, 400); throw e; }
  const { upload, title, extracted } = stored;

  let ingestId: string | null = null;
  let aiUsed = false;
  let aiError: string | null = null;
  let proposal: Proposal = heuristicProposal(extracted, upload.name);
  if (mode !== "deck") {
    const r = await ingest(c, extracted, upload.name, form.get("useAi") !== "0");
    proposal = r.proposal; aiUsed = r.aiUsed; aiError = r.aiError;
    const [row] = await db.insert(schema.designIngests).values({ userId: user.id, uploadId: upload.id, proposal: proposal as unknown as Record<string, unknown>, aiUsed }).returning();
    ingestId = row.id;
    await db.insert(schema.insightNotes).values({ ingestId: row.id, userId: user.id, ...r.insight, source: aiUsed ? "ai" : "heuristic" });
  }

  let presentationId: string | null = null;
  if (mode !== "design") {
    const shortId = newShortId();
    const doc = emptyDocument(title);
    const tokens = normalizeTokens(proposal.tokens);
    const [p] = await db.insert(schema.presentations).values({
      userId: user.id, designSnapshot: tokens, title: doc.title, slug: makeSlug(doc.title, shortId), shortId, document: doc, revision: 0, sourceKind: "html", uploadId: upload.id,
    }).returning();
    await commitRevision(db, p, doc, tokens, "create", { label: `Uploaded ${upload.name}` });
    presentationId = p.id;
  }
  return c.json({ uploadId: upload.id, presentationId, ingestId, aiUsed, aiError, assets: upload.assets.length });
});

async function ingest(c: { var: AppEnv["Variables"]; env: AppEnv["Bindings"] }, x: Extracted, name: string, useAi: boolean) {
  const base = heuristicProposal(x, name);
  const h = heuristicInsight(x);
  if (useAi) {
    try {
      const cfg = await loadAiConfig(c.var.db, c.env, c.var.user.id);
      const r = await aiIngest(cfg, x, base);
      if (r) {
        return {
          proposal: r.proposal, aiUsed: true, aiError: null,
          insight: { ...h, summary: r.insight.summary || h.summary, strengths: r.insight.strengths.length ? r.insight.strengths : h.strengths, components: r.insight.components.length ? r.insight.components : h.components, layoutPatterns: r.insight.layoutPatterns.length ? r.insight.layoutPatterns : h.layoutPatterns, qualityScore: r.insight.qualityScore },
        };
      }
      return { proposal: base, aiUsed: false, aiError: "The model's answer could not be used; showing the deterministic extraction.", insight: h };
    } catch (e) {
      const msg = e instanceof AiNotConfigured ? "No AI token in Settings: names and rules come from the deterministic extraction." : `AI step failed (${(e as Error).message.slice(0, 160)}); showing the deterministic extraction.`;
      return { proposal: base, aiUsed: false, aiError: msg, insight: h };
    }
  }
  return { proposal: base, aiUsed: false, aiError: null, insight: h };
}

export const ingests = new Hono<AppEnv>();

async function ownedIngest(c: { var: AppEnv["Variables"] }, id: string) {
  if (!isUuid(id)) return null;
  const [row] = await c.var.db.select({ ingest: schema.designIngests, upload: schema.uploads }).from(schema.designIngests)
    .innerJoin(schema.uploads, eq(schema.uploads.id, schema.designIngests.uploadId))
    .where(and(eq(schema.designIngests.id, id), eq(schema.designIngests.userId, c.var.user.id))).limit(1);
  return row ?? null;
}

ingests.get("/:id", async (c) => {
  const row = await ownedIngest(c, c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  const x = row.upload.extracted as unknown as Extracted;
  const [note] = await c.var.db.select().from(schema.insightNotes).where(eq(schema.insightNotes.ingestId, row.ingest.id)).limit(1);
  return c.json({
    ingest: { ...row.ingest, proposal: { ...row.ingest.proposal, tokens: normalizeTokens((row.ingest.proposal as { tokens?: unknown }).tokens) } },
    upload: { id: row.upload.id, name: row.upload.name, size: row.upload.size, assets: row.upload.assets.length },
    extracted: { colors: x.colors?.all?.slice(0, 16) ?? [], fonts: x.fonts, typeScale: x.typeScale?.slice(0, 10) ?? [], radius: x.radius ?? [], spacing: x.spacing?.slice(0, 8) ?? [], cssVars: x.cssVars?.slice(0, 40) ?? [], structure: x.structure, layout: x.layout },
    insight: note ?? null,
    contentUrl: await signedContentUrl(c.env, row.upload.id),
  });
});

const Approve = z.object({ name: z.string().trim().min(1).max(80).optional(), description: z.string().max(300).optional(), tokens: z.unknown().optional() });
ingests.post("/:id/approve", async (c) => {
  const row = await ownedIngest(c, c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  if (row.ingest.status !== "pending") return c.json({ error: `Already ${row.ingest.status}.` }, 409);
  const body = Approve.safeParse(await c.req.json().catch(() => ({})));
  if (!body.success) return c.json({ error: "Invalid request" }, 400);
  const prop = row.ingest.proposal as unknown as Proposal;
  const t = DesignTokensSchema.safeParse(body.data.tokens ?? normalizeTokens(prop.tokens));
  if (!t.success) return c.json({ error: t.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, 400);
  // Private by default; an admin can promote it to global later.
  const [ds] = await c.var.db.insert(schema.designSystems).values({
    userId: c.var.user.id, name: body.data.name ?? prop.name, description: (body.data.description ?? prop.description ?? "").slice(0, 300), tokens: t.data,
    visibility: "private", source: "ingest", rules: prop.rules ?? {},
  }).returning();
  await recordCreate(c.var.db, ds, "ingest");
  await c.var.db.update(schema.designIngests).set({ status: "approved", designSystemId: ds.id }).where(eq(schema.designIngests.id, row.ingest.id));
  return c.json({ designSystem: ds });
});

ingests.post("/:id/discard", async (c) => {
  const row = await ownedIngest(c, c.req.param("id"));
  if (!row) return c.json({ error: "Not found" }, 404);
  await c.var.db.update(schema.designIngests).set({ status: "discarded" }).where(eq(schema.designIngests.id, row.ingest.id));
  return c.json({ ok: true });
});
