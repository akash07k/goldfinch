import type { MiddlewareHandler } from "hono";

export const requireJson: MiddlewareHandler = async (context, next) => {
  if (
    context.req.method === "POST" &&
    context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json"
  )
    return context.json({ error: { code: "invalid-content-type", message: "Expected JSON" } }, 415);
  await next();
};
