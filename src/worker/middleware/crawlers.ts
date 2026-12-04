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
  if (c.env.BLOCK_KNOWN_CRAWLERS === "true") {
    const ua = c.req.header("user-agent") ?? "";
    if (KNOWN_CRAWLERS.some((r) => r.test(ua))) return c.text("Forbidden", 403);
  }
  await next();
};
