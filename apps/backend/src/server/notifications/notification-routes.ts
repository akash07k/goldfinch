import { validateNotificationDraft, validatePendingNotifications } from "contracts";
import { Hono } from "hono";
import type { createNotificationHistory } from "./notification-history";

export function notificationRoutes(
  history: ReturnType<typeof createNotificationHistory>,
  reportError: (error: Error) => void,
  pending: () => unknown,
  writeFailures: () => number,
) {
  const app = new Hono();

  app.use("*", async (context, next) => {
    context.header("cache-control", "no-store");
    await next();
  });

  app.get("/", async (context) => {
    try {
      return context.json(await history.load());
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
      return context.json(
        {
          error: { code: "notification-read-failed", message: "Cannot read notification history." },
        },
        500,
      );
    }
  });

  app.get("/pending", (context) => {
    try {
      return context.json(validatePendingNotifications(pending()));
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
      return context.json(
        { error: { code: "pending-input-unavailable", message: "Cannot read pending inputs." } },
        500,
      );
    }
  });

  app.get("/status", (context) => context.json({ writeFailures: writeFailures() }));

  app.post("/", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let action: unknown;
    try {
      action = await context.req.json();
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid notification action." } },
        400,
      );
    }
    if (typeof action !== "object" || action === null || !("type" in action))
      return context.json(
        { error: { code: "invalid-request", message: "Invalid notification action." } },
        400,
      );
    if (action.type === "clear" && Object.keys(action).length === 1) {
      try {
        await history.clear();
        return context.json({ ok: true });
      } catch (error) {
        reportError(error instanceof Error ? error : new Error(String(error)));
        return context.json(
          { error: { code: "notification-clear-failed", message: "Cannot clear notifications." } },
          500,
        );
      }
    }
    if (!("value" in action) || Object.keys(action).length !== 2)
      return context.json(
        { error: { code: "invalid-request", message: "Invalid notification action." } },
        400,
      );
    if (action.type === "append") {
      let draft: ReturnType<typeof validateNotificationDraft>;
      try {
        draft = validateNotificationDraft(action.value);
        if (draft.source !== "frontend") throw new Error("Invalid notification source");
      } catch {
        return context.json(
          { error: { code: "invalid-request", message: "Invalid frontend notification." } },
          400,
        );
      }
      try {
        return context.json(await history.append(draft), 201);
      } catch (error) {
        reportError(error instanceof Error ? error : new Error(String(error)));
        return context.json(
          { error: { code: "notification-save-failed", message: "Cannot save notification." } },
          500,
        );
      }
    }
    if (action.type === "remove" && typeof action.value === "string" && action.value) {
      try {
        await history.remove(action.value);
        return context.json({ ok: true });
      } catch (error) {
        reportError(error instanceof Error ? error : new Error(String(error)));
        return context.json(
          { error: { code: "notification-remove-failed", message: "Cannot clear notification." } },
          500,
        );
      }
    }
    return context.json(
      { error: { code: "invalid-request", message: "Invalid notification action." } },
      400,
    );
  });

  return app;
}
