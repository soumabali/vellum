import { and, asc, eq, gt, inArray } from "drizzle-orm";
import type { Db } from "../db";
import { schema } from "../db";
import type { Env } from "../env";
import { decryptSecret } from "../lib/crypto";
import { LAYOUT_IDS, migrateDocument, type PresentationDocument } from "../../shared/document";
import { FREEFORM_EXAMPLES, LAYOUT_EXAMPLES } from "../../shared/examples";
import { normalizeTokens } from "../../shared/tokens";
import { applyPatch, parseModelResponse, PatchError, type ModelResponse } from "../../shared/patch";
import { AiError, createAdapter, DEFAULT_CAPABILITIES, type AiConfig, type Msg, type ToolDef, type Usage } from "./adapter";
import { buildMessages, RECENT_TURNS } from "./context";
import { buildSystemPrefix, PATCH_JSON_SCHEMA } from "./prompt";
import { assetCatalog, searchAssets } from "../services/assets";
import { commitRevision, nextSeq } from "../services/presentations";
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

export interface ChatInput { text: string; activeSlideIds?: string[]; imageDataUrls?: string[] }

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

  const { messages, focusIds, estimatedTokens } = buildMessages({
    systemPrefix: await systemPrefix(db), doc, tokens, activeSlideIds: input.activeSlideIds ?? [], summary: pres.chatSummary,
    recent, files, userText: input.text, imageUrls: caps.vision ? input.imageDataUrls : [], softInputLimit: caps.softInputLimit,
  });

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

  let response: ModelResponse | null = null;
  let result: ReturnType<typeof applyPatch> | null = null;
  let lastError = "";
  let repairNotes: string[] = [];
  for (let round = 0; round < 6 && !result; round++) {
    const r = await adapter.complete({ messages: convo, tools: TOOLS, jsonSchema: { name: "vellum_patch", schema: PATCH_JSON_SCHEMA }, cacheKey: `vellum:${user.id}`, maxOutputTokens: 32000 });
    add(r.usage);
    if (r.toolCalls.length) {
      convo.push({ role: "assistant", content: r.content, toolCalls: r.toolCalls });
      for (const tc of r.toolCalls) {
        toolLog.push(tc.name);
        convo.push({ role: "tool", toolCallId: tc.id, content: await runTool(tc.name, tc.arguments) });
      }
      continue;
    }
    try {
      const parsed = parseModelJson(r.content);
      response = parsed.response;
      result = applyPatch(doc, tokens, response.ops);
      repairNotes = [...new Set([...parsed.notes, ...result.notes])].slice(0, 12);
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      if (round >= 3) break;
      convo.push({ role: "assistant", content: r.content });
      convo.push({ role: "user", content: `Your previous response could not be applied: ${lastError}\nReturn the corrected JSON object only.` });
    }
  }

  const asstSeq = userSeq + 1;
  if (!response || !result) {
    const msg = `I could not produce a valid change (${lastError || "no response"}). Nothing was modified; try rephrasing.`;
    await db.insert(schema.presentationMessages).values({ userId: user.id, presentationId: pres.id, seq: asstSeq, role: "assistant", content: msg, meta: { error: lastError, usage } });
    throw new AiError(msg, 422);
  }

  const changed = response.ops.length > 0;
  let revision = pres.revision;
  const [asst] = await db.insert(schema.presentationMessages).values({
    userId: user.id, presentationId: pres.id, seq: asstSeq, role: "assistant", content: response.reply,
    meta: { ops: response.ops.length, opTypes: response.ops.map((o) => o.op), usage, focusIds, estimatedTokens, tools: toolLog, repairs: repairNotes },
  }).returning({ id: schema.presentationMessages.id });
  if (changed) {
    revision = await commitRevision(db, pres, result.document, result.tokens, "ai", { label: input.text.slice(0, 120), patch: response.ops, messageId: asst.id });
    await db.update(schema.presentationMessages).set({ meta: { ops: response.ops.length, opTypes: response.ops.map((o) => o.op), usage, focusIds, estimatedTokens, tools: toolLog, repairs: repairNotes, revision } })
      .where(eq(schema.presentationMessages.id, asst.id));
  }
  return { reply: response.reply, ops: response.ops, revision, changed, usage, focusIds, estimatedTokens, userSeq, repairs: repairNotes };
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
