import { validateLocalNetworkSettings } from "contracts";
import { Hono } from "hono";
import type { createLocalNetwork } from "./local-network";

export function localNetworkRoute(manager: ReturnType<typeof createLocalNetwork>) {
  const app = new Hono();
  app.get("/", (context) => context.json(manager.status()));
  app.post("/", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json") {
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    }
    let preference;
    try {
      preference = validateLocalNetworkSettings(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid Local network settings." } },
        400,
      );
    }
    try {
      await manager.update(preference);
      return context.json(manager.status());
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Cannot change Local network access.";
      return context.json({ error: { code: "local-network-failed", message } }, 500);
    }
  });
  return app;
}
