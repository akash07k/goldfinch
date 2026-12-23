import { isIP } from "node:net";
import type { MiddlewareHandler } from "hono";

export type OriginPolicy = string | { remote: true; browserOrigins?: readonly string[] };

// Matching Host and Origin is not enough for public DNS names, which can be rebound to this
// backend. Bracketed IPv6 literals count as dotless names.
function trustedHost(hostname: string) {
  return (
    isIP(hostname) === 4 ||
    !hostname.includes(".") ||
    /\.(localhost|local|lan|home\.arpa|internal|ts\.net)$/u.test(hostname)
  );
}

export function apiOrigin(getAllowedOrigin: () => OriginPolicy): MiddlewareHandler {
  return async (context, next) => {
    const origin = context.req.header("origin");
    const allowedOrigin = getAllowedOrigin();
    const embedded = origin === "http://tauri.localhost";
    const configured =
      typeof allowedOrigin !== "string" &&
      origin !== undefined &&
      (allowedOrigin.browserOrigins?.includes(origin) ?? false);
    let allowed: boolean;
    if (typeof allowedOrigin === "string") {
      allowed =
        new URL(context.req.url).origin === allowedOrigin &&
        (origin === undefined || origin === allowedOrigin || embedded);
    } else {
      try {
        const url = new URL(context.req.url);
        allowed =
          origin === undefined ||
          embedded ||
          configured ||
          (new URL(origin).host === url.host && trustedHost(url.hostname));
      } catch {
        allowed = false;
      }
    }
    if (!allowed) {
      return context.json({ error: { code: "origin-denied", message: "Origin not allowed" } }, 403);
    }
    if ((embedded || configured) && context.req.method === "OPTIONS") {
      context.header("access-control-allow-origin", origin);
      context.header("vary", "Origin");
      if (typeof allowedOrigin !== "string") {
        context.header("access-control-allow-credentials", "true");
      }
      context.header("access-control-allow-methods", "GET, POST");
      context.header(
        "access-control-allow-headers",
        typeof allowedOrigin === "string" ? "content-type" : "content-type, x-goldfinch-controller",
      );
      return context.body(null, 204);
    }
    await next();
    if (embedded || configured) {
      context.header("access-control-allow-origin", origin);
      context.header("vary", "Origin");
      if (typeof allowedOrigin !== "string") {
        context.header("access-control-allow-credentials", "true");
      }
    }
  };
}
