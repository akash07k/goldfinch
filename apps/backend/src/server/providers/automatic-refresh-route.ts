import { validateSettings, type Settings } from "contracts";
import { Hono } from "hono";

export function automaticRefreshRoute(
  update: ((enabled: boolean) => Promise<Settings>) | undefined,
  cancel: () => void,
  publish: () => void,
  reportError: (error: Error) => void,
) {
  const app = new Hono();
  app.post("/automatic-catalog-refresh", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let enabled: boolean;
    try {
      const value: unknown = await context.req.json();
      if (
        !value ||
        typeof value !== "object" ||
        Object.keys(value).length !== 1 ||
        !("enabled" in value) ||
        typeof value.enabled !== "boolean"
      )
        throw new Error("Invalid preference");
      enabled = value.enabled;
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid preference" } },
        400,
      );
    }
    if (!update)
      return context.json(
        { error: { code: "settings-unavailable", message: "Cannot save settings" } },
        503,
      );
    let saved: Settings;
    try {
      saved = validateSettings(await update(enabled));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot save settings";
      return context.json({ error: { code: "settings-save-failed", message } }, 500);
    }
    if (!enabled) cancel();
    try {
      publish();
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
    }
    return context.json(saved);
  });
  return app;
}
