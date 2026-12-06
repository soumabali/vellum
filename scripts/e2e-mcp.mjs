// PT-8: remote MCP server + OAuth 2.1 (PKCE, DCR) end to end with the official MCP SDK client.
//   npm run dev  &  node scripts/e2e-mcp.mjs        (local only: refuses Neon)
import crypto from "node:crypto";
import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { connect } from "./db.mjs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:8787";
const ADMIN_EMAIL = process.env.E2E_EMAIL ?? "wayan@vellum.local";
const ADMIN_PASSWORD = process.env.E2E_PASSWORD ?? "vellum-local-2026";
let passed = 0, total = 0;
const check = (name, cond, extra = "") => { total++; if (cond) passed++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra && !cond ? "  " + String(extra).slice(0, 400) : ""}`); if (!cond) process.exitCode = 1; };

const sql = connect();
if (/neon\.tech/.test(process.env.DATABASE_URL ?? "")) throw new Error("Refusing to run against a Neon database.");
await sql`delete from rate_limits`;

class Web {
  constructor() { this.jar = new Map(); }
  get cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  store(res) {
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [pair, ...attrs] = sc.split(";"); const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim(), v = pair.slice(i + 1).trim();
      if (!v || attrs.some((a) => /max-age=0\b/i.test(a))) this.jar.delete(k); else this.jar.set(k, v);
    }
  }
  async call(path, { method, body, headers } = {}) {
    const res = await fetch(BASE + path, { redirect: "manual", method: method ?? (body ? "POST" : "GET"), headers: { ...(this.jar.size ? { cookie: this.cookie } : {}), ...(body ? { "content-type": "application/json" } : {}), ...(headers ?? {}) }, body: body ? JSON.stringify(body) : undefined });
    this.store(res);
    const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = { text }; }
    return { status: res.status, json, headers: res.headers, text };
  }
}
const rpc = async (token, body, headers = {}) => {
  const res = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, json, headers: res.headers, text };
};
const callTool = (token, name, args = {}) => rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }).then((r) => r.json?.result ?? r.json);

const tag = Date.now().toString(36);
const PW = "correct-horse-1";
const A = new Web(), B = new Web(), admin = new Web();
const emailA = `mcp-a-${tag}@test.local`, emailB = `mcp-b-${tag}@test.local`;
check("user A registers", (await A.call("/api/auth/register", { body: { name: "Ayu", email: emailA, password: PW } })).status === 200);
await B.call("/api/auth/register", { body: { name: "Bagus", email: emailB, password: PW } });
check("admin signs in", (await admin.call("/api/auth/login", { body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } })).status === 200);
const idA = (await sql`select id from users where email = ${emailA}`)[0].id;

// ---------- discovery ----------
let r = await A.call("/.well-known/oauth-protected-resource/mcp");
check("protected-resource metadata: resource + authorization server", r.json.resource === `${BASE}/mcp` && r.json.authorization_servers?.[0] === BASE, r.text);
check("PRM also at the root well-known path", (await A.call("/.well-known/oauth-protected-resource")).json.resource === `${BASE}/mcp`);
r = await A.call("/.well-known/oauth-authorization-server");
const as = r.json;
check("AS metadata: S256, DCR, public clients, iss (CIMD not advertised)", as.issuer === BASE && as.code_challenge_methods_supported?.includes("S256") && as.registration_endpoint === `${BASE}/oauth/register`
  && as.token_endpoint_auth_methods_supported?.includes("none") && as.client_id_metadata_document_supported === false && as.authorization_response_iss_parameter_supported === true, r.text);
check("metadata is CORS-enabled", r.headers.get("access-control-allow-origin") === "*");
r = await rpc(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
check("unauthenticated /mcp → 401 with resource_metadata challenge", r.status === 401 && /resource_metadata="[^"]+oauth-protected-resource\/mcp"/.test(r.headers.get("www-authenticate") ?? ""), r.headers.get("www-authenticate"));
r = await rpc("vlm_at_" + "x".repeat(43), { jsonrpc: "2.0", id: 1, method: "ping" });
check("unknown token → 401 invalid_token", r.status === 401 && /invalid_token/.test(r.headers.get("www-authenticate") ?? ""));

// ---------- DCR validation ----------
for (const bad of [["javascript:alert(1)"], ["http://evil.example/cb"], ["https://ok.example/cb#frag"], []]) {
  r = await A.call("/oauth/register", { body: { client_name: "Bad", redirect_uris: bad } });
  check(`DCR rejects redirect_uris ${JSON.stringify(bad)}`, r.status === 400 && r.json.error === "invalid_redirect_uri", r.text);
}
r = await A.call("/oauth/register", { body: { client_name: "Secret client", redirect_uris: ["https://ok.example/cb"], token_endpoint_auth_method: "client_secret_basic", grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"] } });
check("DCR registers every client as public (auth method none, no secret, unsupported grants dropped)", r.status === 201 && r.json.token_endpoint_auth_method === "none" && !r.json.client_secret && r.json.grant_types.join() === "authorization_code,refresh_token", r.text);
r = await A.call("/oauth/register", { body: { client_name: "Implicit", redirect_uris: ["https://ok.example/cb"], grant_types: ["implicit"] } });
check("DCR requires authorization_code", r.status === 400);

// ---------- full OAuth with the SDK client ----------
/** OAuthClientProvider whose "browser" is a signed-in cookie session that approves the consent screen. */
class Provider {
  constructor(web, { allowWrite = true, name = "E2E SDK client" } = {}) { this.web = web; this.allowWrite = allowWrite; this.name = name; this._tokens = undefined; this._client = undefined; this._verifier = ""; this.code = null; this.lastAuthUrl = null; this.consent = null; }
  get redirectUrl() { return "http://127.0.0.1:53682/callback"; }
  get clientMetadata() { return { client_name: this.name, redirect_uris: [this.redirectUrl], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }; }
  state() { this._state = crypto.randomBytes(12).toString("base64url"); return this._state; }
  clientInformation() { return this._client; }
  saveClientInformation(c) { this._client = c; }
  tokens() { return this._tokens; }
  saveTokens(t) { this._tokens = t; }
  saveCodeVerifier(v) { this._verifier = v; }
  codeVerifier() { return this._verifier; }
  async redirectToAuthorization(url) {
    this.lastAuthUrl = url;
    const params = Object.fromEntries(url.searchParams);
    const info = await this.web.call(`/api/oauth/authorize?${url.searchParams}`);
    this.consent = info;
    if (info.status !== 200 || !info.json.client) throw new Error(`consent info failed: ${info.status} ${info.text}`);
    const scopes = info.json.scopes.map((s) => s.id).filter((s) => this.allowWrite || s !== "design_systems:write");
    const d = await this.web.call("/api/oauth/authorize", { body: { params, approve: true, scopes } });
    const back = new URL(d.json.redirect);
    this.callback = back;
    this.code = back.searchParams.get("code");
  }
}
async function oauthConnect(web, opts) {
  const provider = new Provider(web, opts);
  let transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { authProvider: provider });
  const client = new McpClient({ name: "vellum-e2e", version: "1.0.0" });
  let threw = null;
  try { await client.connect(transport); } catch (e) { threw = e; }
  if (!(threw instanceof UnauthorizedError)) throw new Error(`expected UnauthorizedError, got ${threw}`);
  await transport.finishAuth(provider.code);
  transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), { authProvider: provider });
  const c2 = new McpClient({ name: "vellum-e2e", version: "1.0.0" });
  await c2.connect(transport);
  return { client: c2, provider };
}

const { client, provider } = await oauthConnect(A);
check("consent info names the client and scopes", provider.consent.json.client.name === "E2E SDK client" && provider.consent.json.scopes.length === 2, provider.consent.text);
check("authorize URL carries PKCE S256 + resource", provider.lastAuthUrl.searchParams.get("code_challenge_method") === "S256" && provider.lastAuthUrl.searchParams.get("resource") === `${BASE}/mcp`, provider.lastAuthUrl.toString());
check("redirect back carries code, state and iss", !!provider.code && provider.callback.searchParams.get("iss") === BASE && provider.callback.searchParams.get("state") === provider._state, provider.callback?.toString());
check("SDK received access + refresh tokens", /^vlm_at_/.test(provider._tokens?.access_token ?? "") && /^vlm_rt_/.test(provider._tokens?.refresh_token ?? ""));
const stored = await sql`select token_hash, kind from mcp_tokens where user_id = ${idA}`;
check("tokens stored hashed only", stored.length >= 2 && stored.every((t) => /^[0-9a-f]{64}$/.test(t.token_hash) && t.token_hash !== provider._tokens.access_token));
check("server info + instructions", client.getServerVersion()?.name === "vellum" && (client.getInstructions() ?? "").length > 100);
const AT = provider._tokens.access_token;

const tools = (await client.listTools()).tools;
const names = tools.map((t) => t.name);
const expected = ["get_guidelines", "list_design_systems", "get_design_system", "list_versions", "create_design_system", "update_design_system", "validate_design_system", "preview_design_system", "list_insights", "search", "fetch"];
check("tools/list has all tools", expected.every((n) => names.includes(n)), names.join(","));
check("read tools carry readOnlyHint, write tools don't", tools.every((t) => (["create_design_system", "update_design_system"].includes(t.name) ? t.annotations?.readOnlyHint === false : t.annotations?.readOnlyHint === true)));
const upd = tools.find((t) => t.name === "update_design_system");
check("strict schemas (additionalProperties false, nested too)", upd.inputSchema.additionalProperties === false && upd.inputSchema.properties.tokens.properties.colors.additionalProperties === false, JSON.stringify(upd.inputSchema).slice(0, 300));
check("descriptions are present", tools.every((t) => (t.description ?? "").length > 40));

let res = await client.callTool({ name: "get_guidelines", arguments: { topic: "tokens" } });
check("get_guidelines returns the token format", !res.isError && /colors:/.test(res.content[0].text) && /headingFont/.test(res.content[0].text));
res = await client.callTool({ name: "get_guidelines", arguments: { topic: "all" } });
check("guidelines contain no internal prompt text", !/system prompt|You are Vellum|tool_choice/i.test(res.content[0].text));
res = await client.callTool({ name: "list_design_systems", arguments: {} });
check("new user has no design systems", res.structuredContent.count === 0, JSON.stringify(res.structuredContent));
res = await client.callTool({ name: "create_design_system", arguments: {
  name: "Kopi Brand", description: "Warm coffee-house brand for pitch decks.", base_preset: "Paper Studio",
  tokens: { colors: { accent: "#7a3e1d", chart: ["#7a3e1d", "#2f2a24", "#c99a5b", "#6b8f71"] }, typography: { headingFont: "Helvetica Neue", bodyFont: "Inter" } },
  rules: { do: ["Lead with the takeaway"], dont: ["More than 5 bullets"], components: [{ name: "KPI tile", description: "Surface card with accent stat", usage: "3 per slide" }] },
} });
const dsId = res.structuredContent?.id;
check("create_design_system → id, v1 active", !res.isError && /^[0-9a-f-]{36}$/.test(dsId) && res.structuredContent.version === 1 && res.structuredContent.status === "active", JSON.stringify(res).slice(0, 400));
check("unknown font mapped and reported", res.structuredContent.notes.some((n) => /Helvetica Neue/.test(n)), JSON.stringify(res.structuredContent.notes));
check("validation included", typeof res.structuredContent.validation?.score === "number");
let row = (await sql`select origin, active_version, draft_version, tokens from design_systems where id = ${dsId}`)[0];
check("row: origin mcp, active v1, no draft", row.origin === "mcp" && row.active_version === 1 && row.draft_version === null);
check("one version row", (await sql`select count(*)::int n from design_system_versions where design_system_id = ${dsId}`)[0].n === 1);
const fontsAllowed = Object.keys(JSON.parse((await import("node:fs")).readFileSync("src/shared/fonts.generated.json", "utf8")));
check("stored fonts are installed families", fontsAllowed.includes(row.tokens.typography.headingFont) && fontsAllowed.includes(row.tokens.typography.bodyFont), JSON.stringify(row.tokens.typography));

res = await client.callTool({ name: "update_design_system", arguments: { id: dsId, tokens: { colors: { accent: "#0b6e4f" }, layout: { radius: 4 } }, rules: { voice: ["Plain, warm"] }, note: "Greener accent" } });
check("update → draft v2", !res.isError && res.structuredContent.version === 2 && res.structuredContent.status === "draft" && res.structuredContent.changed.includes("tokens.colors.accent"), JSON.stringify(res).slice(0, 300));
row = (await sql`select active_version, draft_version, tokens from design_systems where id = ${dsId}`)[0];
check("active tokens unchanged until activation (decks unaffected)", row.active_version === 1 && row.draft_version === 2 && row.tokens.colors.accent === "#7a3e1d");
res = await client.callTool({ name: "update_design_system", arguments: { id: dsId, tokens: { layout: { radius: 12 } } } });
check("second update builds on the draft (v3 keeps v2 accent)", res.structuredContent.version === 3 && res.structuredContent.basedOn === 2);
res = await client.callTool({ name: "get_design_system", arguments: { id: dsId } });
check("get_design_system returns newest (draft) version", res.structuredContent.version === 3 && res.structuredContent.status === "draft" && res.structuredContent.tokens.colors.accent === "#0b6e4f" && res.structuredContent.rules.voice?.[0] === "Plain, warm");
check("logo URLs are not exposed", !("lightUrl" in res.structuredContent.tokens.logo));
res = await client.callTool({ name: "get_design_system", arguments: { id: dsId, version: 1 } });
check("get_design_system version 1 (active)", res.structuredContent.status === "active" && res.structuredContent.tokens.colors.accent === "#7a3e1d");
res = await client.callTool({ name: "list_versions", arguments: { id: dsId } });
check("list_versions newest first with statuses", res.structuredContent.versions.map((v) => v.version).join() === "3,2,1" && res.structuredContent.versions[0].status === "draft" && res.structuredContent.versions[1].note === "Greener accent");

// strict input
res = await client.callTool({ name: "update_design_system", arguments: { id: dsId, tokens: { colors: { accent: "red" } } } });
check("invalid hex rejected as tool error", res.isError && /hex/i.test(res.content[0].text));
res = await client.callTool({ name: "update_design_system", arguments: { id: dsId, tokens: { logo: { lightUrl: "https://evil.example/x.png" } } } });
check("logo URL cannot be set (unknown key)", res.isError);
res = await client.callTool({ name: "update_design_system", arguments: { id: dsId, tokens: { motion: { transition: "explode" } } } });
check("motion preset must exist", res.isError);
res = await client.callTool({ name: "update_design_system", arguments: { id: dsId, rules: { do: ["x".repeat(500)] } } });
check("rule length limited", res.isError);
res = await client.callTool({ name: "update_design_system", arguments: { id: dsId } });
check("empty patch rejected", res.isError);
r = await rpc(AT, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_guidelines", arguments: { pad: "x".repeat(70_000) } } }));
check("oversized request → 413", r.status === 413);

// validation
res = await client.callTool({ name: "validate_design_system", arguments: { tokens: { colors: { text: "#777777", background: "#808080" } } } });
check("validate (candidate) flags low contrast as error", res.structuredContent.ok === false && res.structuredContent.issues.some((i) => i.level === "error" && i.path === "colors.text"), JSON.stringify(res.structuredContent).slice(0, 300));
res = await client.callTool({ name: "validate_design_system", arguments: { id: dsId } });
check("validate (saved) returns ratios + score", typeof res.structuredContent.ratios?.["text/background"] === "number" && res.structuredContent.version === 3);

// preview
res = await client.callTool({ name: "preview_design_system", arguments: { id: dsId, compare_with_previous: true } });
const purl = res.structuredContent?.url;
check("preview link (signed, ~30 min)", !res.isError && purl?.startsWith(`${BASE}/preview/ds/${dsId}/`) && Math.abs(new Date(res.structuredContent.expiresAt) - Date.now() - 30 * 60_000) < 120_000, JSON.stringify(res).slice(0, 300));
check("compare targets: latest draft v3 vs active v1", res.structuredContent.latestVersion === 3 && res.structuredContent.previousVersion === 1);
r = await fetch(purl);
let html = await r.text();
check("preview page renders (no sign-in) with two frames", r.status === 200 && (html.match(/<iframe /g) ?? []).length === 2 && html.includes("Kopi Brand"), r.status);
check("preview page: no scripts, CSP, frame-ancestors none", !/<script/i.test(html) && /frame-ancestors 'none'/.test(r.headers.get("content-security-policy") ?? ""));
const frameSrc = html.match(/src="([^"]+frame\?v=3)"/)?.[1];
r = await fetch(BASE + frameSrc.replaceAll("&amp;", "&"));
const frame = await r.text();
check("frame renders with the real renderer, sandboxed", r.status === 200 && frame.includes("<section") && /sandbox allow-scripts/.test(r.headers.get("content-security-policy") ?? "") && frame.includes("#0b6e4f"), r.status);
r = await fetch(purl.replace(/\/[A-Za-z0-9_-]+(\?|$)/, "/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA$1"));
check("tampered signature → 404", r.status === 404);
{ // expired link, signed with the same derived key the Worker uses (local dev key; never printed)
  const appKey = Buffer.from(process.env.APP_ENCRYPTION_KEY, "base64");
  const sub = crypto.createHmac("sha256", appKey).update("vellum-mcp-preview-v1").digest();
  const exp = Math.floor(Date.now() / 1000) - 5;
  const sig = crypto.createHmac("sha256", sub).update(`${dsId}.${idA}.${exp}`).digest("base64url");
  r = await fetch(`${BASE}/preview/ds/${dsId}/${exp}/${sig}`);
  check("expired preview link → 410", r.status === 410, r.status);
  const future = Math.floor(Date.now() / 1000) + 60;
  const sig2 = crypto.createHmac("sha256", sub).update(`${dsId}.${idA}.${future}`).digest("base64url");
  check("validly signed fresh link works (signing scheme matches)", (await fetch(`${BASE}/preview/ds/${dsId}/${future}/${sig2}`)).status === 200);
}

// PT-13: usage limits + component presets authored over MCP
{
  let x = await client.callTool({ name: "get_guidelines", arguments: { topic: "usage" } });
  const gtext = x.content?.[0]?.text ?? JSON.stringify(x.structuredContent ?? {});
  check("pt13: get_guidelines topic usage documents usage + presets", !x.isError && /backgroundLimits/.test(gtext) && /presets/.test(gtext), gtext.slice(0, 200));
  x = await client.callTool({ name: "validate_design_system", arguments: { tokens: { colors: { text: "#F4F6F3", background: "#171C22", surface: "#242E3B", accent: "#10AF13", chart: ["#10AF13", "#FFDE59", "#68A7D8", "#F4F6F3", "#E58B70"] } } } });
  const iss = x.structuredContent?.issues ?? [];
  check("pt13: validate warns: chart color equals text, and 5 colors wrap (c6 = c1); still ok", x.structuredContent?.ok === true && iss.some((i) => i.level === "warning" && /text/.test(i.message) && i.path.startsWith("colors.chart")) && iss.some((i) => /c6 = c1/.test(i.message)), JSON.stringify(iss).slice(0, 400));
  x = await client.callTool({ name: "create_design_system", arguments: { name: "Limits Co", description: "Calm brand with background limits.", base_preset: "Paper Studio",
    tokens: { usage: { backgrounds: ["default", "surface", "inverse"], backgroundLimits: { inverse: 1 }, blockedCardFills: ["accent"], maxAccentFills: 1 }, presets: { comparison: { variant: "cards" }, callout: { variant: "outline", tone: "accent" } } } } });
  const lid = x.structuredContent?.id;
  check("pt13: create_design_system accepts usage + presets", !x.isError && !!lid, JSON.stringify(x).slice(0, 300));
  let lrow = (await sql`select tokens from design_systems where id = ${lid}`)[0];
  check("pt13: usage + presets stored on v1", lrow?.tokens?.usage?.backgrounds?.join() === "default,surface,inverse" && lrow.tokens.presets?.comparison?.variant === "cards");
  x = await client.callTool({ name: "update_design_system", arguments: { id: lid, tokens: { usage: { backgrounds: ["default", "surface"] } } } });
  check("pt13: update with usage creates a draft and replaces usage whole", !x.isError && x.structuredContent.status === "draft" && x.structuredContent.changed.some((c) => c.startsWith("tokens.usage")), JSON.stringify(x.structuredContent).slice(0, 300));
  const v2 = (await sql`select tokens from design_system_versions where design_system_id = ${lid} and version = 2`)[0];
  check("pt13: replaced whole (old limits gone in the draft)", v2.tokens.usage.backgrounds.join() === "default,surface" && !v2.tokens.usage.backgroundLimits && !v2.tokens.usage.blockedCardFills);
  lrow = (await sql`select tokens, active_version from design_systems where id = ${lid}`)[0];
  check("pt13: active version unchanged by the MCP draft", lrow.active_version === 1 && lrow.tokens.usage.backgroundLimits?.inverse === 1);
  x = await client.callTool({ name: "update_design_system", arguments: { id: lid, tokens: { usage: null } } });
  check("pt13: usage null removes the section", !x.isError && x.structuredContent.changed.includes("tokens.usage (removed)"), JSON.stringify(x.structuredContent?.changed));
  const v3r = (await sql`select tokens from design_system_versions where design_system_id = ${lid} order by version desc limit 1`)[0];
  check("pt13: removed usage absent, presets kept", !v3r.tokens.usage && v3r.tokens.presets?.callout?.tone === "accent");
  x = await client.callTool({ name: "update_design_system", arguments: { id: lid, tokens: { usage: { backgrounds: ["aurora2"] } } } });
  check("pt13: invalid background id rejected", !!x.isError);
  x = await client.callTool({ name: "preview_design_system", arguments: { id: lid } });
  const cons = x.structuredContent?.consistency;
  check("pt13: preview includes a read-only consistency report", !x.isError && cons && Array.isArray(cons.issues) && typeof cons.warnings === "number", JSON.stringify(x.structuredContent).slice(0, 300));
  await sql`delete from design_systems where id = ${lid}`;
}

// insights, search, fetch, resources, prompts
res = await client.callTool({ name: "list_insights", arguments: {} });
const ins = JSON.stringify(res.structuredContent ?? {});
check("list_insights anonymised (no ids, emails, summaries)", !res.isError && !/userId|user_id|email|summary|ingestId|"id"/.test(ins) && !/@[a-z]+\.(local|com)/.test(ins), ins.slice(0, 300));
res = await client.callTool({ name: "search", arguments: { query: "kopi" } });
check("search finds the design system", res.structuredContent.results.some((x) => x.id === `ds:${dsId}`));
res = await client.callTool({ name: "fetch", arguments: { id: `ds:${dsId}` } });
check("fetch returns the document", res.structuredContent.title === "Design system: Kopi Brand" && res.structuredContent.text.includes("#0b6e4f"));
const resources = await client.listResources();
check("resources: guidelines", resources.resources.some((x) => x.uri === "vellum://guidelines/tokens"));
const rr = await client.readResource({ uri: "vellum://guidelines/color" });
check("read resource", /Color/.test(rr.contents[0].text));
const pr = await client.getPrompt({ name: "build_design_system", arguments: { brand: "Kopi" } });
check("prompt", pr.messages[0].content.text.includes("Kopi"));
r = await rpc(AT, [{ jsonrpc: "2.0", method: "notifications/initialized" }]);
check("notification-only POST → 202", r.status === 202);
r = await rpc(AT, [{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", id: 2, method: "nope" }]);
check("batch: ping ok + method not found", Array.isArray(r.json) && r.json[0].result && r.json[1].error?.code === -32601);
r = await rpc(AT, { jsonrpc: "2.0", id: 1, method: "ping" }, { "mcp-protocol-version": "1999-01-01" });
check("unsupported protocol version header → 400", r.status === 400);
check("GET /mcp → 405 (no SSE stream)", (await fetch(`${BASE}/mcp`, { headers: { authorization: `Bearer ${AT}` } })).status === 405);

// ---------- least privilege ----------
const dsB = (await B.call("/api/design-systems", { body: { name: "Bagus private", presetIndex: 2 } })).json.designSystem.id;
res = await callTool(AT, "get_design_system", { id: dsB });
check("A cannot read B's design system", res.isError && /not found/i.test(res.content[0].text));
res = await callTool(AT, "update_design_system", { id: dsB, name: "pwned" });
check("A cannot update B's design system", res.isError);
check("B's design system untouched", (await sql`select name from design_systems where id = ${dsB}`)[0].name === "Bagus private");
r = await admin.call("/api/mcp/tokens", { body: { name: "admin pat", scopes: ["design_systems:read", "design_systems:write"], days: 7 } });
const adminPat = r.json.token;
check("admin can make a PAT (own account)", /^vlm_pat_/.test(adminPat ?? ""), r.text);
res = await callTool(adminPat, "get_design_system", { id: dsId });
check("admin's MCP token cannot read other users' design systems", res.isError);
res = await callTool(adminPat, "list_design_systems");
check("admin MCP list only shows own (no Vellum-owned copies)", !res.isError && res.structuredContent.designSystems.every((d) => d.id !== dsId && d.id !== dsB));
await admin.call(`/api/mcp/tokens/${r.json.tokenInfo.id}`, { method: "DELETE" });

// ---------- scopes ----------
r = await A.call("/api/mcp/tokens", { body: { name: "read only", scopes: ["design_systems:read"], days: 7 } });
const readPat = r.json.token;
check("PAT shown once, prefix + last four", /^vlm_pat_/.test(readPat) && r.json.tokenInfo.lastFour === readPat.slice(-4));
check("PAT stored hashed", (await sql`select count(*)::int n from mcp_tokens where token_hash = ${crypto.createHash("sha256").update(readPat).digest("hex")}`)[0].n === 1
  && (await sql`select count(*)::int n from mcp_tokens where token_hash = ${readPat}`)[0].n === 0);
res = await callTool(readPat, "list_design_systems");
check("read PAT can list", !res.isError && res.structuredContent.count === 1);
res = await callTool(readPat, "create_design_system", { name: "nope" });
check("read PAT cannot create (insufficient_scope + www_authenticate meta)", res.isError && /design_systems:write/.test(res.content[0].text) && /insufficient_scope/.test(res._meta?.["mcp/www_authenticate"]?.[0] ?? ""), JSON.stringify(res).slice(0, 300));
r = await A.call("/api/mcp/tokens", { body: { name: "bad", scopes: ["admin"], days: 7 } });
check("PAT with unknown scope rejected", r.status === 400);
r = await A.call("/api/mcp/tokens", { body: { name: "bad", scopes: ["design_systems:read"], days: 9999 } });
check("PAT with arbitrary expiry rejected", r.status === 400);
const ro = await oauthConnect(A, { allowWrite: false, name: "Read-only app" });
check("consent can narrow to read-only", ro.provider._tokens.scope === "design_systems:read", ro.provider._tokens.scope);
res = await ro.client.callTool({ name: "update_design_system", arguments: { id: dsId, name: "x" } });
check("read-only OAuth token cannot write", res.isError);

// ---------- token endpoint hardening ----------
{
  const reg = (await A.call("/oauth/register", { body: { client_name: "Manual", redirect_uris: ["https://manual.example/cb"] } })).json;
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const params = { response_type: "code", client_id: reg.client_id, redirect_uri: "https://manual.example/cb", code_challenge: challenge, code_challenge_method: "S256", state: "st1", resource: `${BASE}/mcp`, scope: "design_systems:read design_systems:write" };
  r = await A.call("/api/oauth/authorize", { body: { params: { ...params, redirect_uri: "https://evil.example/cb" }, approve: true } });
  check("unregistered redirect_uri never redirected", r.status === 400 && !r.json.redirect);
  r = await A.call("/api/oauth/authorize", { body: { params: { ...params, code_challenge_method: "plain" }, approve: true } });
  check("plain PKCE refused (error redirect with iss)", new URL(r.json.redirect).searchParams.get("error") === "invalid_request" && new URL(r.json.redirect).searchParams.get("iss") === BASE);
  r = await A.call("/api/oauth/authorize", { body: { params: { ...params, resource: "https://other.example/mcp" }, approve: true } });
  check("foreign resource refused", new URL(r.json.redirect).searchParams.get("error") === "invalid_target");
  r = await A.call("/api/oauth/authorize", { body: { params, approve: false } });
  check("deny → access_denied + state + iss", (() => { const u = new URL(r.json.redirect); return u.searchParams.get("error") === "access_denied" && u.searchParams.get("state") === "st1" && u.searchParams.get("iss") === BASE; })());
  r = await A.call("/api/oauth/authorize", { body: { params, approve: true } });
  const code = new URL(r.json.redirect).searchParams.get("code");
  const tok = (body) => fetch(`${BASE}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body) }).then(async (x) => ({ status: x.status, json: await x.json() }));
  let t = await tok({ grant_type: "authorization_code", code, code_verifier: crypto.randomBytes(32).toString("base64url"), client_id: reg.client_id, redirect_uri: params.redirect_uri });
  check("wrong PKCE verifier → invalid_grant", t.status === 400 && t.json.error === "invalid_grant");
  r = await A.call("/api/oauth/authorize", { body: { params, approve: true } });
  const code2 = new URL(r.json.redirect).searchParams.get("code");
  t = await tok({ grant_type: "authorization_code", code: code2, code_verifier: verifier, client_id: reg.client_id, redirect_uri: params.redirect_uri, resource: `${BASE}/mcp` });
  check("code exchange works", t.status === 200 && t.json.token_type === "Bearer" && t.json.expires_in === 3600, JSON.stringify(t.json));
  const first = t.json;
  t = await tok({ grant_type: "authorization_code", code: code2, code_verifier: verifier, client_id: reg.client_id });
  check("code replay → invalid_grant", t.status === 400 && t.json.error === "invalid_grant");
  r = await rpc(first.access_token, { jsonrpc: "2.0", id: 1, method: "ping" });
  check("code replay revoked the tokens issued from it", r.status === 401);
  // fresh grant for refresh tests
  r = await A.call("/api/oauth/authorize", { body: { params, approve: true } });
  t = await tok({ grant_type: "authorization_code", code: new URL(r.json.redirect).searchParams.get("code"), code_verifier: verifier, client_id: reg.client_id });
  const pair = t.json;
  t = await tok({ grant_type: "refresh_token", refresh_token: pair.refresh_token, client_id: reg.client_id });
  check("refresh rotates tokens", t.status === 200 && t.json.refresh_token !== pair.refresh_token);
  const pair2 = t.json;
  check("new access token works", (await rpc(pair2.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status === 200);
  t = await tok({ grant_type: "refresh_token", refresh_token: pair.refresh_token, client_id: reg.client_id });
  check("refresh token reuse → invalid_grant + whole grant revoked", t.status === 400 && (await rpc(pair2.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status === 401);
  t = await tok({ grant_type: "password", username: "x" });
  check("unsupported grant type", t.json.error === "unsupported_grant_type");
}

// ---------- settings: list + revoke ----------
r = await A.call("/api/mcp/connections");
check("settings lists MCP URL, grants and PATs", r.json.mcpUrl === `${BASE}/mcp` && r.json.grants.some((g) => g.clientName === "E2E SDK client") && r.json.tokens.some((t) => t.name === "read only"), r.text.slice(0, 300));
check("settings never returns token hashes", !/token_hash|tokenHash|[0-9a-f]{64}/.test(r.text));
const g = r.json.grants.find((x) => x.clientName === "E2E SDK client");
check("B cannot revoke A's grant", (await B.call(`/api/mcp/grants/${g.id}`, { method: "DELETE" })).status === 404);
r = await A.call(`/api/mcp/grants/${g.id}`, { method: "DELETE" });
check("revoke grant", r.status === 200);
r = await rpc(AT, { jsonrpc: "2.0", id: 1, method: "ping" });
check("revoked grant's access token → 401", r.status === 401);
const rt = await fetch(`${BASE}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: provider._tokens.refresh_token }) });
check("revoked grant's refresh token → invalid_grant", rt.status === 400);
const patId = (await A.call("/api/mcp/connections")).json.tokens.find((t) => t.name === "read only").id;
await A.call(`/api/mcp/tokens/${patId}`, { method: "DELETE" });
check("revoked PAT → 401", (await rpc(readPat, { jsonrpc: "2.0", id: 1, method: "ping" })).status === 401);
{ // expired PAT
  const p = (await A.call("/api/mcp/tokens", { body: { name: "soon", scopes: ["design_systems:read"], days: 7 } })).json;
  await sql`update mcp_tokens set expires_at = now() - interval '1 second' where id = ${p.tokenInfo.id}`;
  check("expired PAT → 401", (await rpc(p.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status === 401);
}

// ---------- rate limits ----------
const pat = (await A.call("/api/mcp/tokens", { body: { name: "limits", scopes: ["design_systems:read", "design_systems:write"], days: 7 } })).json;
await sql`insert into rate_limits (key, count, window_start) values (${`mcp-write:${pat.tokenInfo.id}`}, 30, now()) on conflict (key) do update set count = 30, window_start = now()`;
res = await callTool(pat.token, "update_design_system", { id: dsId, name: "limited" });
check("write rate limit per token (30/min)", res.isError && /Rate limit/.test(res.content[0].text));
await sql`insert into rate_limits (key, count, window_start) values (${`mcp-preview:${pat.tokenInfo.id}`}, 20, now()) on conflict (key) do update set count = 20, window_start = now()`;
res = await callTool(pat.token, "preview_design_system", { id: dsId });
check("preview rate limit per token", res.isError && /Rate limit/.test(res.content[0].text));
await sql`insert into rate_limits (key, count, window_start) values (${`mcp:${pat.tokenInfo.id}`}, 120, now()) on conflict (key) do update set count = 120, window_start = now()`;
r = await rpc(pat.token, { jsonrpc: "2.0", id: 1, method: "ping" });
check("request rate limit per token → 429 + Retry-After", r.status === 429 && Number(r.headers.get("retry-after")) > 0);
const pat2 = (await A.call("/api/mcp/tokens", { body: { name: "other", scopes: ["design_systems:read"], days: 7 } })).json;
check("limits are per token (another token still works)", (await rpc(pat2.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status === 200);

// ---------- impersonation ----------
r = await admin.call(`/api/admin/users/${idA}/impersonate`, { method: "POST" });
check("admin starts impersonating A", r.status === 200);
r = await admin.call(`/api/oauth/authorize?client_id=x`);
check("consent API blocked while impersonating", r.status === 403);
r = await admin.call("/api/oauth/authorize", { body: { params: {}, approve: true } });
check("consent approve blocked while impersonating", r.status === 403);
r = await admin.call("/api/mcp/tokens", { body: { name: "imp", scopes: ["design_systems:read"], days: 7 } });
check("PAT creation blocked while impersonating", r.status === 403);
r = await admin.call(`/api/mcp/tokens/${pat2.tokenInfo.id}`, { method: "DELETE" });
check("PAT revoke blocked while impersonating", r.status === 403);
await admin.call("/api/auth/stop-impersonating", { method: "POST" });

// ---------- inactive user ----------
await admin.call(`/api/admin/users/${idA}`, { method: "PATCH", body: { isActive: false } });
check("disabled user's token rejected", (await rpc(pat2.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status === 401);
await admin.call(`/api/admin/users/${idA}`, { method: "PATCH", body: { isActive: true } });
await A.call("/api/auth/login", { body: { email: emailA, password: PW } });

// ---------- versions in the app ----------
r = await A.call(`/api/design-systems/${dsId}/versions`);
check("app: versions list", r.status === 200 && r.json.draftVersion === 3 && r.json.versions.length === 3);
check("B cannot list A's versions", (await B.call(`/api/design-systems/${dsId}/versions`)).status === 404);
r = await A.call(`/api/design-systems/${dsId}/versions/3/activate`, { method: "POST" });
check("activate draft → active v3, no draft", r.status === 200 && r.json.designSystem.activeVersion === 3 && r.json.designSystem.draftVersion === null && r.json.designSystem.tokens.colors.accent === "#0b6e4f");
r = await A.call(`/api/design-systems/${dsId}/versions/1/activate`, { method: "POST" });
check("restore v1 → new active v4 with v1 tokens", r.json.restored === true && r.json.designSystem.activeVersion === 4 && r.json.designSystem.tokens.colors.accent === "#7a3e1d");
r = await A.call(`/api/design-systems/${dsId}`, { method: "PUT", body: { name: "Kopi Brand 2" } });
check("app edit creates active v5", r.status === 200 && r.json.designSystem.activeVersion === 5);
await callTool(pat2.token, "list_design_systems"); // read works
const w = (await A.call("/api/mcp/tokens", { body: { name: "w", scopes: ["design_systems:read", "design_systems:write"], days: 7 } })).json;
await callTool(w.token, "update_design_system", { id: dsId, description: "draft again" });
r = await A.call(`/api/design-systems/${dsId}/draft/discard`, { method: "POST" });
check("discard draft", r.status === 200 && r.json.designSystem.draftVersion === null && r.json.designSystem.activeVersion === 5);
r = await A.call("/api/design-systems", { body: { name: "App made", presetIndex: 0 } });
check("app-created design system gets v1 history", (await sql`select count(*)::int n from design_system_versions where design_system_id = ${r.json.designSystem.id}`)[0].n === 1);
r = await A.call(`/api/design-systems/${dsId}/versions/99/activate`, { method: "POST" });
check("unknown version → 404", r.status === 404);

// ---------- admin: all design systems, make global ----------
check("non-admin cannot list all design systems", (await A.call("/api/admin/design-systems")).status === 403);
r = await admin.call(`/api/admin/design-systems?q=${encodeURIComponent(emailA)}`);
const listed = r.json.designSystems?.find((d) => d.id === dsId);
check("admin sees A's MCP design system with origin + versions", listed?.origin === "mcp" && listed.versionCount >= 5 && listed.email === emailA, r.text.slice(0, 300));
check("admin list includes private app-made systems too", r.json.designSystems.some((d) => d.name === "App made"));
r = await admin.call(`/api/admin/design-systems/${dsId}/make-global`, { method: "POST" });
const copy = r.json.designSystem;
check("make global → Vellum-owned global copy", r.status === 200 && copy.vellumOwned === true && copy.visibility === "global" && copy.templateSourceId === dsId && copy.id !== dsId);
r = await A.call(`/api/design-systems/${dsId}`);
check("owner sees 'used as template' marker", !!r.json.designSystem.templateUsedAt);
r = await B.call("/api/design-systems");
const seen = r.json.designSystems.find((d) => d.id === copy.id);
check("other users see the Vellum template, without the source id", seen && seen.owned === false && seen.templateSourceId === null);
await A.call(`/api/design-systems/${dsId}`, { method: "PUT", body: { name: "Owner renamed" } });
check("owner's later edit doesn't change the copy", (await sql`select name from design_systems where id = ${copy.id}`)[0].name === "Kopi Brand 2");
await A.call(`/api/design-systems/${dsId}`, { method: "DELETE" });
check("owner's deletion doesn't delete the copy", (await sql`select count(*)::int n from design_systems where id = ${copy.id}`)[0].n === 1);
check("preview link dies with the deleted design system", (await fetch(purl)).status === 404);
res = await callTool(pat2.token, "list_design_systems");
check("deleted design system is hidden from MCP list_design_systems", !res.isError && !(res.structuredContent.designSystems ?? []).some((d) => d.id === dsId));
res = await callTool(pat2.token, "get_design_system", { id: dsId });
check("MCP get_design_system cannot fetch a deleted system", res.isError && /not found/i.test(res.content[0].text));
r = await admin.call(`/api/admin/design-systems/${copy.id}/make-global`, { method: "POST" });
check("can't make a template of a template", r.status === 400);

// ---------- audit ----------
r = await admin.call("/api/admin/audit?action=mcp.");
const actions = new Set(r.json.entries.map((e) => e.action));
check("audit log records MCP actions", ["mcp.grant", "mcp.tool.create_design_system", "mcp.tool.update_design_system", "mcp.pat.create", "mcp.grant.revoke", "mcp.denied"].every((a) => actions.has(a)), [...actions].join(","));
check("audit filter returns only mcp.*", r.json.entries.every((e) => e.action.startsWith("mcp.")));
check("audit meta never contains tokens", !/vlm_(at|rt|pat|ac)_/.test(JSON.stringify(r.json.entries)));

// cleanup: test users (cascade) + the template copy
await sql`delete from design_systems where id = ${copy.id}`;
await A.call("/api/auth/delete-account", { body: { password: PW } });
await B.call("/api/auth/delete-account", { body: { password: PW } });
await sql`delete from rate_limits`;
await sql.end();
console.log(`\n${passed}/${total} passed`);
