import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../env";

/**
 * Extension point: block known crawler / AI-training user agents outright.
 * Off by default (BLOCK_KNOWN_CRAWLERS="true" to enable). noindex headers + robots.txt apply regardless.
 * Add patterns here; later this can move to a DB/KV-backed list without touching routes.
 */
export const KNOWN_CRAWLERS: RegExp[] = [
  /googlebot/i, /bingbot/i, /duckduckbot/i, /baiduspider/i, /yandex/i, /applebot/i,
  /gptbot/i, /chatgpt-user/i, /oai-searchbot/i, /claudebot/i, /claude-web/i, /anthropic-ai/i,
  /perplexitybot/i, /ccbot/i, /bytespider/i, /amazonbot/i, /google-extended/i, /meta-externalagent/i, /cohere-ai/i,
];

export const crawlerPolicy: MiddlewareHandler<AppEnv> = async (c, next) => {
  // MCP / OAuth endpoints are called by AI clients on the user's behalf (e.g. ChatGPT-User): never blocked here.
  const p = c.req.path;
  const mcpPath = p === "/mcp" || p.startsWith("/mcp/") || p.startsWith("/oauth/") || p.startsWith("/.well-known/oauth-") || p.startsWith("/preview/ds/");
  if (c.env.BLOCK_KNOWN_CRAWLERS === "true" && !mcpPath) {
    const ua = c.req.header("user-agent") ?? "";
    if (KNOWN_CRAWLERS.some((r) => r.test(ua))) return c.text("Forbidden", 403);
  }
  await next();
};
