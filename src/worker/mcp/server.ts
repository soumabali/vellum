import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { createDb } from "../db";
import { audit, rateLimit } from "../lib/security";
import { guidelines, GUIDELINE_TOPICS } from "../../shared/guidelines";
import { authenticateBearer, prmUrl, SCOPES, type BearerAuth } from "./oauth";
import { fail, TOOLS, ToolError, toolJsonSchema, type ToolResult } from "./tools";
import pkg from "../../../package.json";

/**
 * Remote MCP server, Streamable HTTP transport (stateless JSON responses, no session ids).
 * Every request needs a bearer token (OAuth access token or personal access token); a 401 points to the
 * protected-resource metadata so clients like ChatGPT start the OAuth flow.
 */
export const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 64 * 1024;
const LIMITS = { all: [120, 60], write: [30, 60], preview: [20, 600] } as const;

export const INSTRUCTIONS = `Vellum MCP: build and refine the user's own Vellum presentation design systems (colors, fonts, layout, motion, rules, components). Start with get_guidelines, then list_design_systems. create_design_system makes a new one; update_design_system saves a DRAFT version the user activates in Vellum. Run validate_design_system and share preview_design_system links (30 min). Optional tokens.usage / tokens.presets make design rules enforceable (get_guidelines topic usage).
Details: tokens are strict structured data (see get_guidelines topic "tokens"). Only installed fonts are used; others are mapped and reported in notes. Logos are uploaded in the Vellum app. You can only see and edit the signed-in user's own design systems. Admins of this Vellum instance can see all design systems.`;

const RESOURCES = [
  { uri: "vellum://guidelines", name: "guidelines", title: "Vellum design guidelines (all topics)", mimeType: "text/markdown" },
  ...GUIDELINE_TOPICS.map((t) => ({ uri: `vellum://guidelines/${t}`, name: `guidelines-${t}`, title: `Vellum guidelines: ${t}`, mimeType: "text/markdown" })),
];
const PROMPTS = [{
  name: "build_design_system", title: "Build a design system from a brand",
  description: "Guided workflow: gather the brand, create the design system, validate and preview it.",
  arguments: [{ name: "brand", description: "Brand name, mood, colors or a short description", required: true }],
}];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const rpcError = (id: Rpc["id"], code: number, message: string, data?: unknown) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message, ...(data ? { data } : {}) } });
const result = (id: Rpc["id"], r: unknown) => ({ jsonrpc: "2.0", id, result: r });

export const mcp = new Hono<AppEnv>();
const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, GET, DELETE, OPTIONS", "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id", "access-control-expose-headers": "www-authenticate, mcp-session-id, mcp-protocol-version", "access-control-max-age": "86400" };
mcp.use("*", async (c, next) => {
  if (c.req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const { db, client } = createDb(c.env);
  c.set("db", db);
  try { await next(); } finally { c.executionCtx.waitUntil(client.end({ timeout: 5 }).catch(() => {})); }
  for (const [k, v] of Object.entries(CORS)) c.res.headers.set(k, v);
  c.res.headers.set("cache-control", "no-store");
});

const challenge = (c: Context<AppEnv>, extra = "") => `Bearer resource_metadata="${prmUrl(c)}", scope="${SCOPES.join(" ")}"${extra}`;
const unauthorized = (c: Context<AppEnv>, msg = "Sign in to Vellum to use this server.") =>
  c.json(rpcError(null, -32001, msg), 401, { "www-authenticate": challenge(c, msg.includes("expired") ? ', error="invalid_token"' : "") });

// No server-initiated stream and no sessions: GET/DELETE are not offered.
mcp.get("/", (c) => c.json(rpcError(null, -32000, "Use POST (Streamable HTTP, JSON responses)."), 405, { allow: "POST, OPTIONS" }));
mcp.delete("/", (c) => c.body(null, 405, { allow: "POST, OPTIONS" }));

mcp.post("/", async (c) => {
  const auth = await authenticateBearer(c.var.db, c.req.header("authorization"));
  if (!auth) return unauthorized(c, c.req.header("authorization") ? "The access token is invalid, expired or revoked." : undefined);
  const pv = c.req.header("mcp-protocol-version");
  if (pv && !SUPPORTED_VERSIONS.includes(pv)) return c.json(rpcError(null, -32600, `Unsupported MCP-Protocol-Version ${pv}`), 400);
  const all = await rateLimit(c.var.db, `mcp:${auth.token.id}`, LIMITS.all[0], LIMITS.all[1]);
  if (!all.ok) return c.json(rpcError(null, -32002, `Rate limit: ${LIMITS.all[0]} requests per minute per token. Retry in ${all.retryAfter}s.`), 429, { "retry-after": String(all.retryAfter) });
  if (Number(c.req.header("content-length") ?? 0) > MAX_BODY) return c.json(rpcError(null, -32600, "Request too large (64 KB max)."), 413);
  const text = await c.req.text();
  if (text.length > MAX_BODY) return c.json(rpcError(null, -32600, "Request too large (64 KB max)."), 413);
  let body: unknown;
  try { body = JSON.parse(text); } catch { return c.json(rpcError(null, -32700, "Parse error"), 400); }
  c.set("user", auth.user);
  c.set("impersonator", null);
  const msgs = (Array.isArray(body) ? body : [body]) as Rpc[];
  if (!msgs.length || msgs.length > 20) return c.json(rpcError(null, -32600, "Invalid request"), 400);
  const out: unknown[] = [];
  for (const m of msgs) {
    if (!m || typeof m !== "object" || m.jsonrpc !== "2.0") { out.push(rpcError(null, -32600, "Invalid request")); continue; }
    if (!m.method) continue; // a response from the client: nothing to do
    if (m.id === undefined || m.id === null) continue; // notification
    out.push(await handle(c, auth, m));
  }
  if (!out.length) return c.body(null, 202);
  return c.json(Array.isArray(body) ? out : out[0]);
});

async function handle(c: Context<AppEnv>, auth: BearerAuth, m: Rpc) {
  const p = (m.params ?? {}) as Record<string, any>;
  switch (m.method) {
    case "initialize": {
      const asked = String(p.protocolVersion ?? "");
      return result(m.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false }, resources: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: { name: "vellum", title: "Vellum design systems", version: pkg.version, websiteUrl: new URL(c.req.url).origin },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping": return result(m.id, {});
    case "tools/list":
      return result(m.id, { tools: TOOLS.map((t) => ({
        name: t.name, title: t.title, description: t.description, inputSchema: toolJsonSchema(t),
        annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: false, idempotentHint: t.readOnly, openWorldHint: false },
        _meta: { securitySchemes: [{ type: "oauth2", scopes: [t.scope] }] },
      })) });
    case "tools/call": return result(m.id, await callTool(c, auth, String(p.name ?? ""), p.arguments ?? {}));
    case "resources/list": return result(m.id, { resources: RESOURCES });
    case "resources/templates/list": return result(m.id, { resourceTemplates: [] });
    case "resources/read": {
      const uri = String(p.uri ?? "");
      const topic = uri === "vellum://guidelines" ? "all" : uri.startsWith("vellum://guidelines/") ? uri.slice(20) : null;
      if (!topic || (topic !== "all" && !(GUIDELINE_TOPICS as readonly string[]).includes(topic))) return rpcError(m.id, -32002, "Resource not found", { uri });
      return result(m.id, { contents: [{ uri, mimeType: "text/markdown", text: guidelines(topic as "all") }] });
    }
    case "prompts/list": return result(m.id, { prompts: PROMPTS });
    case "prompts/get": {
      if (p.name !== "build_design_system") return rpcError(m.id, -32602, "Unknown prompt");
      const brand = String(p.arguments?.brand ?? "").slice(0, 500);
      return result(m.id, { description: PROMPTS[0].description, messages: [{ role: "user", content: { type: "text", text:
        `Build a Vellum design system for this brand: ${brand}\n\n1. Call get_guidelines (topics tokens, color, typography).\n2. Check list_design_systems for an existing one to update instead.\n3. Create it with create_design_system (or update_design_system), including 6 distinct chart colors (never the text or background color), typography rules, do/don't and 3-6 named components. If the brand needs hard limits (allowed backgrounds, no accent-filled cards, one inverse slide per deck) or fixed component looks, add tokens.usage and tokens.presets (get_guidelines topic 'usage').\n4. Run validate_design_system and fix every error.\n5. Share a preview_design_system link and explain what to activate in Vellum.` } }] });
    }
    case "logging/setLevel": return result(m.id, {});
    default: return rpcError(m.id, -32601, `Method not found: ${m.method}`);
  }
}

async function callTool(c: Context<AppEnv>, auth: BearerAuth, name: string, args: unknown): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return fail(`Unknown tool ${name}. Call tools/list.`);
  if (!auth.scopes.includes(tool.scope)) {
    await audit(c, "mcp.denied", { userId: auth.user.id, id: null }, { tool: name, reason: "scope", client: auth.clientName });
    return { ...fail(`This connection was granted without the ${tool.scope} scope. Reconnect Vellum and allow editing to use ${name}.`),
      _meta: { "mcp/www_authenticate": [challenge(c, `, error="insufficient_scope", scope="${tool.scope}"`)] } };
  }
  const extra = tool.write ? ["write", ...LIMITS.write] as const : tool.name === "preview_design_system" ? ["preview", ...LIMITS.preview] as const : null;
  if (extra) {
    const r = await rateLimit(c.var.db, `mcp-${extra[0]}:${auth.token.id}`, extra[1], extra[2]);
    if (!r.ok) return fail(`Rate limit: at most ${extra[1]} ${extra[0]} calls per ${extra[2] / 60} min for this connection. Retry in ${r.retryAfter}s.`);
  }
  const parsed = tool.input.safeParse(args ?? {});
  if (!parsed.success) return fail(`Invalid arguments for ${name}: ${parsed.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`);
  const origin = new URL(c.req.url).origin;
  let res: ToolResult;
  try {
    res = await tool.run({ c, auth, origin }, parsed.data);
  } catch (e) {
    if (e instanceof ToolError) res = fail(e.message);
    else { console.error("MCP tool error:", name, (e as Error).message); res = fail("Something went wrong on the server."); }
  }
  const a = (args ?? {}) as Record<string, unknown>;
  const sc = res.structuredContent ?? {};
  await audit(c, `mcp.tool.${name}`, { userId: auth.user.id, id: typeof sc.id === "string" ? sc.id : typeof a.id === "string" ? a.id.slice(0, 80) : null }, {
    client: auth.clientName, tokenKind: auth.token.kind, ok: !res.isError, ...(typeof sc.version === "number" ? { version: sc.version } : {}),
  });
  return res;
}
