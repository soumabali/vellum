import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { Db } from "../db";
import { schema } from "../db";
import type { Env } from "../env";
import { decryptSecret } from "../lib/crypto";
import { LAYOUT_IDS, migrateDocument, outline, type PresentationDocument } from "../../shared/document";
import { FREEFORM_EXAMPLES, LAYOUT_EXAMPLES } from "../../shared/examples";
import { normalizeTokens } from "../../shared/tokens";
import { applyFallbacks, applyPatch, parseModelResponse, PatchError, type Fallback, type PatchOp } from "../../shared/patch";
import { composeReply } from "./summary";
import { AiError, createAdapter, DEFAULT_CAPABILITIES, type AiConfig, type Msg, type ToolDef, type Usage } from "./adapter";
import { buildMessages, RECENT_TURNS } from "./context";
import { buildSystemPrefix, PATCH_JSON_SCHEMA } from "./prompt";
import { assetCatalog, searchAssets } from "../services/assets";
import { commitRevision, nextSeq } from "../services/presentations";
import { deckDesign } from "../services/deckDesign";
import { checkDeck, consistencyContext, enforceUsage } from "../../shared/designUsage";
import type { Presentation, User } from "../db/schema";

export class AiNotConfigured extends Error {}

export async function loadAiConfig(db: Db, env: Env, userId: string): Promise<AiConfig> {
  const [s] = await db.select().from(schema.aiSettings).where(eq(schema.aiSettings.userId, userId)).limit(1);
  if (!s || !s.tokenCiphertext) throw new AiNotConfigured("AI is not configured yet. Add a model, base URL and API token in Settings.");
  const token = await decryptSecret(s.tokenCiphertext, env.APP_ENCRYPTION_KEY, userId).catch(() => {
    throw new AiNotConfigured("The stored API token could not be decrypted (APP_ENCRYPTION_KEY changed?). Re-enter it in Settings.");
  });
  return { baseUrl: s.baseUrl, model: s.model, token, apiMode: s.apiMode as AiConfig["apiMode"], capabilities: s.capabilities ?? {} };
}

const TOOLS: ToolDef[] = [
  { name: "read_file", description: "Read a slice of an attached file's extracted text.", parameters: { type: "object", properties: { file_id: { type: "string" }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 100, maximum: 12000 } }, required: ["file_id"] } },
  { name: "get_slides", description: "Get full JSON for slides that are not in <focus_slides>.", parameters: { type: "object", properties: { ids: { type: "array", items: { type: "string" } } }, required: ["ids"] } },
  { name: "layout_example", description: "Get a valid example slide JSON for a layout id (for freeform also pick hero, bento or infographic).", parameters: { type: "object", properties: { layout: { type: "string", enum: [...LAYOUT_IDS] }, style: { type: "string", enum: Object.keys(FREEFORM_EXAMPLES) } }, required: ["layout"] } },
  { name: "search_icons", description: "Search installed icon packs by keyword. Returns icon ids.", parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
];

let prefixCache: { key: string; value: string } | null = null;
async function systemPrefix(db: Db) {
  const catalog = await assetCatalog(db);
  const key = `${catalog.packs.map((p) => p.id).join(",")}|${catalog.icons.length}|${catalog.animations.length}`;
  if (prefixCache?.key !== key) prefixCache = { key, value: buildSystemPrefix(catalog) };
  return prefixCache.value;
}

function parseModelJson(content: string) {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "");
  let json: unknown;
  try { json = JSON.parse(trimmed); } catch {
    const m = trimmed.match(/\{[\s\S]*\}/);
    if (!m) throw new PatchError("Response was not JSON.");
    json = JSON.parse(m[0]);
  }
  return parseModelResponse(json);
}

export interface ChatInput { text: string; activeSlideIds?: string[]; imageDataUrls?: string[]; /** send the deck's consistency report so the model fixes it */ fixConsistency?: boolean }

export async function runChat(db: Db, env: Env, user: User, pres: Presentation, input: ChatInput) {
  const cfg = await loadAiConfig(db, env, user.id);
  const caps = { ...DEFAULT_CAPABILITIES, ...cfg.capabilities };
  const adapter = createAdapter(cfg);
  const doc = migrateDocument(pres.document);
  const tokens = normalizeTokens(pres.designSnapshot);

  // Persist the user turn first (images are not stored in history; only noted).
  const userSeq = await nextSeq(db, pres.id);
  await db.insert(schema.presentationMessages).values({ userId: user.id, presentationId: pres.id, seq: userSeq, role: "user", content: input.text, meta: { activeSlideIds: input.activeSlideIds ?? [], images: input.imageDataUrls?.length ?? 0 } });

  const history = await db.select({ role: schema.presentationMessages.role, content: schema.presentationMessages.content, seq: schema.presentationMessages.seq })
    .from(schema.presentationMessages)
    .where(and(eq(schema.presentationMessages.presentationId, pres.id), gt(schema.presentationMessages.seq, pres.summarizedThroughSeq)))
    .orderBy(asc(schema.presentationMessages.seq));
  const recent = history.filter((m) => m.seq < userSeq && (m.role === "user" || m.role === "assistant")) as { role: "user" | "assistant"; content: string }[];
  const files = await db.select({ id: schema.presentationFiles.id, name: schema.presentationFiles.name, mime: schema.presentationFiles.mime, charCount: schema.presentationFiles.charCount })
    .from(schema.presentationFiles).where(and(eq(schema.presentationFiles.presentationId, pres.id), eq(schema.presentationFiles.userId, user.id)));

  // The deck's design system (rules of the version its snapshot came from) outranks the house style.
  const design = await deckDesign(db, pres);
  const report = input.fixConsistency ? checkDeck(doc, tokens) : null;
  const reportIds = report ? [...new Set(report.issues.slice(0, 8).flatMap((i) => i.slides))].map((n) => doc.slides[n - 1]?.id).filter(Boolean) as string[] : [];
  const { messages, focusIds, estimatedTokens } = buildMessages({
    systemPrefix: await systemPrefix(db), doc, tokens, activeSlideIds: [...(input.activeSlideIds ?? []), ...reportIds], summary: pres.chatSummary,
    recent, files, userText: input.text, imageUrls: caps.vision ? input.imageDataUrls : [], softInputLimit: caps.softInputLimit,
    design: { name: design.name ?? undefined, version: design.version, rules: design.rules, tokens },
    consistency: report ? consistencyContext(report) : undefined,
  });
  const designMsg = messages[1]?.role === "system" && typeof messages[1].content === "string" && messages[1].content.startsWith("<design_system") ? messages[1] : null;

  const usage: Usage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
  const add = (u: Usage) => { usage.inputTokens += u.inputTokens; usage.cachedTokens += u.cachedTokens; usage.outputTokens += u.outputTokens; };
  const convo: Msg[] = [...messages];
  const toolLog: string[] = [];

  async function runTool(name: string, argsRaw: string): Promise<string> {
    let args: any = {};
    try { args = JSON.parse(argsRaw || "{}"); } catch { return "Invalid JSON arguments."; }
    if (name === "read_file") {
      const [f] = await db.select().from(schema.presentationFiles).where(and(eq(schema.presentationFiles.id, String(args.file_id)), eq(schema.presentationFiles.userId, user.id))).limit(1);
      if (!f?.extractedText) return "File not found or has no extractable text.";
      const off = Math.max(0, Number(args.offset) || 0), len = Math.min(12000, Math.max(100, Number(args.length) || 6000));
      return JSON.stringify({ name: f.name, offset: off, total_chars: f.charCount, text: f.extractedText.slice(off, off + len), more: off + len < f.charCount });
    }
    if (name === "get_slides") return JSON.stringify(doc.slides.filter((s) => (args.ids ?? []).includes(s.id)));
    if (name === "layout_example") {
      const id = String(args.layout ?? "");
      if (!LAYOUT_IDS.includes(id)) return `Unknown layout "${id}". Use one of: ${LAYOUT_IDS.join(", ")}`;
      const ex = id === "freeform" && FREEFORM_EXAMPLES[String(args.style ?? "")] ? FREEFORM_EXAMPLES[String(args.style)] : LAYOUT_EXAMPLES[id];
      return JSON.stringify(ex);
    }
    if (name === "search_icons") return JSON.stringify((await searchAssets(db, String(args.query ?? ""), "icon", 40)).map((a) => a.id));
    return `Unknown tool ${name}`;
  }

  // The model answers with ops. Each op is applied on its own: valid ops land, a failing slide gets targeted feedback
  // (only that slide's error, not the whole context again) and a few retries, and what still fails falls back to a
  // simpler layout or the previous slide. One stubborn slide never costs the whole change.
  const MAX_RETRIES = 3;
  let working = doc;
  let workingTokens = tokens;
  const appliedOps: PatchOp[] = [];
  let pending: PendingOp[] = [];
  let modelReply = "";
  let gotResponse = false;
  let lastError = "";
  let retries = 0;
  let toolRounds = 0;
  const notes: string[] = [];
  const log: string[] = [];
  for (let round = 0; round < 14; round++) {
    const r = await adapter.complete({ messages: convo, tools: TOOLS, jsonSchema: { name: "vellum_patch", schema: PATCH_JSON_SCHEMA }, cacheKey: `vellum:${user.id}`, maxOutputTokens: 32000 });
    add(r.usage);
    if (r.toolCalls.length && toolRounds++ < 6) {
      convo.push({ role: "assistant", content: r.content, toolCalls: r.toolCalls });
      for (const tc of r.toolCalls) {
        toolLog.push(tc.name);
        convo.push({ role: "tool", toolCallId: tc.id, content: await runTool(tc.name, tc.arguments) });
      }
      continue;
    }
    let parsed: ReturnType<typeof parseModelJson>;
    try {
      parsed = parseModelJson(r.content);
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      if (retries >= MAX_RETRIES) break;
      retries++;
      log.push(`Retry ${retries}: the response could not be read (${lastError.slice(0, 200)})`);
      convo.push({ role: "assistant", content: r.content });
      convo.push({ role: "user", content: `Your previous response could not be read: ${lastError}\nReturn the corrected JSON object only.` });
      continue;
    }
    gotResponse = true;
    notes.push(...parsed.notes);
    let ops = parsed.response.ops;
    if (retries > 0 && pending.length) ops = retryOps(ops, pending); // a retry may only touch what failed
    if (!modelReply || retries === 0) modelReply = parsed.response.reply;
    let res: ReturnType<typeof applyPatch>;
    try {
      res = applyPatch(working, workingTokens, ops, { lenient: true });
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      if (retries >= MAX_RETRIES) break;
      retries++;
      log.push(`Retry ${retries}: the result did not validate (${lastError.slice(0, 200)})`);
      convo.push({ role: "assistant", content: r.content });
      convo.push({ role: "user", content: `Your previous response could not be applied: ${lastError}\nReturn the corrected JSON object only.` });
      continue;
    }
    working = res.document; workingTokens = res.tokens;
    appliedOps.push(...res.applied);
    notes.push(...res.notes);
    const attempted = new Set(ops.map((o) => ("id" in o ? o.id : undefined)).filter(Boolean));
    const addsAttempted = ops.some((o) => o.op === "add_slide");
    const leftover = retries > 0 ? pending.filter((p) => ((p.op as { op?: string })?.op === "add_slide" ? !addsAttempted : !attempted.has(p.target))) : [];
    pending = [
      ...leftover,
      ...parsed.rejected.map((x) => pendingFromRaw(x.raw, x.message)),
      ...res.failures.map((f) => ({ target: f.target, message: f.message, op: f.op as unknown })),
    ];
    // Retries only count for the slides that were failing; unaffected failures stay in `pending` until fixed.
    if (!pending.length) break;
    if (retries >= MAX_RETRIES) break;
    retries++;
    log.push(`Retry ${retries}: ${pending.length} slide change${pending.length === 1 ? "" : "s"} did not fit (${pending.map((x) => x.target ?? "?").join(", ")})`);
    convo.length = 0;
    convo.push(...retryMessages(messages[0], input.text, working, pending, designMsg));
  }

  const asstSeq = userSeq + 1;
  let fallbacks: Fallback[] = [];
  if (gotResponse && pending.length) {
    const fb = applyFallbacks(working, workingTokens, pending.map((x) => ({ index: 0, op: x.op as PatchOp, target: x.target, message: x.message })));
    working = fb.document;
    appliedOps.push(...fb.ops);
    fallbacks = fb.fallbacks;
    log.push(...fb.fallbacks.map((f) => f.message));
  }
  if (!gotResponse) {
    const msg = `I could not read the model's answer (${lastError || "no response"}). Nothing was modified; try again or rephrase.`;
    await db.insert(schema.presentationMessages).values({ userId: user.id, presentationId: pres.id, seq: asstSeq, role: "assistant", content: msg, meta: { error: lastError, usage } });
    throw new AiError(msg, 422);
  }

  // Final pass of the design-system limits (fallback slides included). Idempotent; no-op without limits.
  const enforced = enforceUsage(working, workingTokens);
  working = enforced.doc;
  log.push(...enforced.notes);
  const changed = appliedOps.length > 0;
  if (!changed && pending.length) {
    const msg = `I could not apply that change (${pending[0].message.slice(0, 300)}). Nothing was modified; try rephrasing or asking for fewer slides at a time.`;
    await db.insert(schema.presentationMessages).values({ userId: user.id, presentationId: pres.id, seq: asstSeq, role: "assistant", content: msg, meta: { error: pending[0].message, usage, retries } });
    throw new AiError(msg, 422);
  }
  const reply = composeReply({ modelReply, applied: appliedOps, slideCount: doc.slides.length, retries, fallbacks });
  const repairNotes = [...new Set([...log, ...notes])].slice(0, 24);
  const stats = { ops: appliedOps.length, opTypes: appliedOps.map((o) => o.op), usage, focusIds, estimatedTokens, tools: toolLog, repairs: repairNotes, retries, fallbacks: fallbacks.map((f) => f.how) };
  let revision = pres.revision;
  const [asst] = await db.insert(schema.presentationMessages).values({
    userId: user.id, presentationId: pres.id, seq: asstSeq, role: "assistant", content: reply, meta: stats,
  }).returning({ id: schema.presentationMessages.id });
  if (changed) {
    revision = await commitRevision(db, pres, working, workingTokens, "ai", { label: input.text.slice(0, 120), patch: appliedOps, messageId: asst.id });
    await db.update(schema.presentationMessages).set({ meta: { ...stats, revision } }).where(eq(schema.presentationMessages.id, asst.id));
  }
  return { reply, ops: appliedOps, revision, changed, usage, focusIds, estimatedTokens, userSeq, repairs: repairNotes, retries, fallbacks: fallbacks.map((f) => f.how) };
}

type PendingOp = { target?: string; message: string; op: unknown };

function pendingFromRaw(raw: unknown, message: string): PendingOp {
  const o = raw as { id?: string; slide?: { id?: string } } | null;
  return { target: o?.id ?? o?.slide?.id, message, op: raw };
}

/** In a retry round only ops for the failed slides (plus idempotent set_* ops) may apply, so nothing is applied twice. */
function retryOps(ops: PatchOp[], pending: PendingOp[]): PatchOp[] {
  const targets = new Set(pending.map((p) => p.target).filter(Boolean));
  let adds = pending.filter((p) => (p.op as { op?: string })?.op === "add_slide").length;
  return ops.filter((o) => {
    if (o.op === "set_title" || o.op === "set_tokens") return true;
    if (o.op === "add_slide") return adds-- > 0;
    if (o.op === "replace_slide" || o.op === "update_slide") return targets.has(o.id);
    return false;
  });
}

/** Compact retry conversation: stable prefix (cached) + outline + the failed ops + per-slide errors. */
function retryMessages(system: Msg, request: string, doc: PresentationDocument, pending: PendingOp[], design: Msg | null = null): Msg[] {
  const failed = pending.map((p) => p.op);
  const lines = pending.map((p) => `- ${p.target ?? "op"}: ${p.message.slice(0, 500)}`).join("\n");
  return [
    system,
    ...(design ? [design] : []),
    { role: "user", content: `<deck_outline>${JSON.stringify(outline(doc))}</deck_outline>\n<request>${request}</request>` },
    { role: "assistant", content: JSON.stringify({ reply: "", ops: failed }) },
    { role: "user", content: `Everything else in your answer was applied. These ${pending.length} op(s) could not be, because:\n${lines}\n\nReturn {"reply": "...", "ops": [...]} with ONLY corrected versions of these ops (same slide ids). Make each slide simpler if needed: fewer blocks, no overlapping text blocks, shorter text, bigger areas for cards. Do not resend anything else.` },
  ];
}

/**
 * Layer 5: fold turns older than the last RECENT_TURNS into a stored running summary.
 * Runs after the response (waitUntil) so it never slows the chat.
 */
export async function maybeSummarize(db: Db, env: Env, userId: string, presentationId: string) {
  const [p] = await db.select().from(schema.presentations).where(and(eq(schema.presentations.id, presentationId), eq(schema.presentations.userId, userId))).limit(1);
  if (!p) return;
  const rows = await db.select().from(schema.presentationMessages)
    .where(and(eq(schema.presentationMessages.presentationId, p.id), gt(schema.presentationMessages.seq, p.summarizedThroughSeq), inArray(schema.presentationMessages.role, ["user", "assistant"])))
    .orderBy(asc(schema.presentationMessages.seq));
  const old = rows.slice(0, Math.max(0, rows.length - RECENT_TURNS));
  if (old.length < 4) return;
  const transcript = old.map((m) => `${m.role}: ${m.content.slice(0, 1500)}`).join("\n");
  let summary = "";
  try {
    const cfg = await loadAiConfig(db, env, userId);
    const r = await createAdapter(cfg).complete({
      messages: [
        { role: "system", content: "Summarize this presentation-editing conversation for future context. Keep: the deck's goal and audience, facts/numbers the user provided, style preferences, decisions, and open requests. Max 180 words, plain text." },
        { role: "user", content: `Existing summary:\n${p.chatSummary || "(none)"}\n\nNew turns:\n${transcript}` },
      ],
      maxOutputTokens: 600,
    });
    summary = r.content.trim();
  } catch { /* fall back below */ }
  if (!summary) summary = `${p.chatSummary}\n${old.filter((m) => m.role === "user").map((m) => `- User asked: ${m.content.slice(0, 160)}`).join("\n")}`.trim().slice(-3000);
  await db.update(schema.presentations).set({ chatSummary: summary, summarizedThroughSeq: old[old.length - 1].seq }).where(eq(schema.presentations.id, p.id));
}

export type { PresentationDocument };
