/**
 * Provider adapter for OpenAI-compatible APIs. Settings only hold model + base URL + token;
 * behavior differences live in `capabilities` so nothing is hardcoded to one model.
 *
 *  - chat_completions (default, most portable): POST {base}/chat/completions with
 *    response_format json_schema (or json_object), optional function tools.
 *    Note: some reasoning models (e.g. gpt-6-luna) only allow function calling on Chat Completions
 *    with reasoning_effort "none" -> set capabilities.reasoningEffort = "none" for those.
 *  - responses: POST {base}/responses, needed for tools + reasoning together on such models.
 */
export type ApiMode = "chat_completions" | "responses";

export interface Capabilities {
  structuredOutputs?: boolean; // json_schema response format (default true)
  tools?: boolean; // function calling (default true)
  vision?: boolean; // image input (default true)
  reasoningEffort?: string | null; // sent only when set, e.g. "none" | "low" | "medium"
  promptCacheKey?: boolean; // send prompt_cache_key to improve prefix cache hits (OpenAI)
  maxContextTokens?: number; // budget hint (default 1_050_000)
  softInputLimit?: number; // stay under this per request (default 200_000; luna bills 2x above 272K)
  temperature?: number | null;
}
export const DEFAULT_CAPABILITIES: Required<Omit<Capabilities, "temperature" | "reasoningEffort">> & Pick<Capabilities, "temperature" | "reasoningEffort"> = {
  structuredOutputs: true, tools: true, vision: true, reasoningEffort: null, promptCacheKey: false,
  maxContextTokens: 1_050_000, softInputLimit: 200_000, temperature: null,
};

export interface AiConfig { baseUrl: string; model: string; token: string; apiMode: ApiMode; capabilities: Capabilities }

export type Part = { type: "text"; text: string } | { type: "image"; url: string };
export interface ToolCall { id: string; name: string; arguments: string }
export type Msg =
  | { role: "system" | "user"; content: string | Part[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };
export interface ToolDef { name: string; description: string; parameters: Record<string, unknown> }
export interface Usage { inputTokens: number; cachedTokens: number; outputTokens: number }
export interface CompletionResult { content: string; toolCalls: ToolCall[]; usage: Usage }
export interface CompletionRequest {
  messages: Msg[];
  tools?: ToolDef[];
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  cacheKey?: string;
  maxOutputTokens?: number;
}

export class AiError extends Error {
  constructor(message: string, public status = 502) { super(message); }
}

const trimBase = (u: string) => u.replace(/\/+$/, "");

async function post(cfg: AiConfig, path: string, body: unknown, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(`${trimBase(cfg.baseUrl)}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.token}` },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    throw new AiError(`Could not reach ${trimBase(cfg.baseUrl)} (${(e as Error).message}). Check the base URL.`);
  }
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const detail = json?.error?.message ?? json?.message ?? text.slice(0, 200);
    const hint = res.status === 401 || res.status === 403 ? "The API token was rejected." : res.status === 404 ? "Model or endpoint not found; check the model name and base URL." : res.status === 429 ? "Rate limited or out of quota." : "";
    throw new AiError(`Provider error ${res.status}. ${hint} ${detail ? `(${String(detail).slice(0, 300)})` : ""}`.trim(), res.status === 429 ? 429 : 502);
  }
  if (!json) throw new AiError("Provider returned a non-JSON response; is the base URL an OpenAI-compatible /v1 endpoint?");
  return json;
}

export interface Adapter { complete(req: CompletionRequest): Promise<CompletionResult> }

export function createAdapter(cfg: AiConfig): Adapter {
  const caps = { ...DEFAULT_CAPABILITIES, ...cfg.capabilities };
  return cfg.apiMode === "responses" ? responsesAdapter(cfg, caps) : chatCompletionsAdapter(cfg, caps);
}

function chatCompletionsAdapter(cfg: AiConfig, caps: typeof DEFAULT_CAPABILITIES): Adapter {
  const toWire = (m: Msg) => {
    if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
    if (m.role === "assistant") return { role: "assistant", content: m.content || null, ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: t.arguments } })) } : {}) };
    if (typeof m.content === "string") return { role: m.role, content: m.content };
    return { role: m.role, content: m.content.filter((p) => p.type === "text" || caps.vision).map((p) => (p.type === "text" ? p : { type: "image_url", image_url: { url: p.url } })) };
  };
  return {
    async complete(req) {
      const body: Record<string, unknown> = { model: cfg.model, messages: req.messages.map(toWire) };
      if (req.tools?.length && caps.tools) { body.tools = req.tools.map((t) => ({ type: "function", function: t })); body.tool_choice = "auto"; }
      if (req.jsonSchema) body.response_format = caps.structuredOutputs ? { type: "json_schema", json_schema: { name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: false } } : { type: "json_object" };
      if (caps.reasoningEffort) body.reasoning_effort = caps.reasoningEffort;
      if (caps.promptCacheKey && req.cacheKey) body.prompt_cache_key = req.cacheKey;
      if (caps.temperature != null) body.temperature = caps.temperature;
      if (req.maxOutputTokens) body.max_completion_tokens = req.maxOutputTokens;
      const json = await post(cfg, "/chat/completions", body);
      const msg = json.choices?.[0]?.message ?? {};
      return {
        content: typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map((p: any) => p.text ?? "").join("") : "",
        toolCalls: (msg.tool_calls ?? []).map((t: any) => ({ id: t.id, name: t.function?.name, arguments: t.function?.arguments ?? "{}" })),
        usage: { inputTokens: json.usage?.prompt_tokens ?? 0, cachedTokens: json.usage?.prompt_tokens_details?.cached_tokens ?? 0, outputTokens: json.usage?.completion_tokens ?? 0 },
      };
    },
  };
}

function responsesAdapter(cfg: AiConfig, caps: typeof DEFAULT_CAPABILITIES): Adapter {
  const toItems = (msgs: Msg[]) => msgs.flatMap((m): unknown[] => {
    if (m.role === "tool") return [{ type: "function_call_output", call_id: m.toolCallId, output: m.content }];
    if (m.role === "assistant") return [
      ...(m.content ? [{ role: "assistant", content: m.content }] : []),
      ...(m.toolCalls ?? []).map((t) => ({ type: "function_call", call_id: t.id, name: t.name, arguments: t.arguments })),
    ];
    const role = m.role === "system" ? "developer" : "user";
    if (typeof m.content === "string") return [{ role, content: m.content }];
    return [{ role, content: m.content.filter((p) => p.type === "text" || caps.vision).map((p) => (p.type === "text" ? { type: "input_text", text: p.text } : { type: "input_image", image_url: p.url })) }];
  });
  return {
    async complete(req) {
      const body: Record<string, unknown> = { model: cfg.model, input: toItems(req.messages), store: false };
      if (req.tools?.length && caps.tools) body.tools = req.tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters }));
      if (req.jsonSchema) body.text = { format: caps.structuredOutputs ? { type: "json_schema", name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: false } : { type: "json_object" } };
      if (caps.reasoningEffort) body.reasoning = { effort: caps.reasoningEffort };
      if (caps.promptCacheKey && req.cacheKey) body.prompt_cache_key = req.cacheKey;
      if (req.maxOutputTokens) body.max_output_tokens = req.maxOutputTokens;
      const json = await post(cfg, "/responses", body);
      const out: any[] = json.output ?? [];
      return {
        content: json.output_text ?? out.filter((o) => o.type === "message").flatMap((o) => o.content ?? []).map((p: any) => p.text ?? "").join(""),
        toolCalls: out.filter((o) => o.type === "function_call").map((o) => ({ id: o.call_id, name: o.name, arguments: o.arguments ?? "{}" })),
        usage: { inputTokens: json.usage?.input_tokens ?? 0, cachedTokens: json.usage?.input_tokens_details?.cached_tokens ?? 0, outputTokens: json.usage?.output_tokens ?? 0 },
      };
    },
  };
}

/** Small request used when settings are saved. */
export async function testConnection(cfg: AiConfig) {
  const adapter = createAdapter({ ...cfg, capabilities: { ...cfg.capabilities } });
  const r = await adapter.complete({ messages: [{ role: "user", content: "Reply with the single word OK." }], maxOutputTokens: 32 });
  return { ok: true, sample: r.content.slice(0, 40), usage: r.usage };
}
