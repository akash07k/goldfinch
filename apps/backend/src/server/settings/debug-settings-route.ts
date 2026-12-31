import { validateDebugAction, validateDebugActionResult, type DebugActionResult } from "contracts";
import { Hono } from "hono";

export function debugSettingsRoute(
  updateDebug: (debug: boolean, fullPayload: boolean) => Promise<DebugActionResult>,
  publishState: () => void,
  reportError: (error: Error) => void,
) {
  const app = new Hono();

  app.post("/debug", async (context) => {
    let debug: boolean;
    let fullPayload: boolean;
    try {
      const action = validateDebugAction(await context.req.json());
      debug = action.debug;
      fullPayload = action.fullPayload ?? false;
      if (fullPayload && !debug) throw new Error("Full payload requires debug logging.");
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid debug preference" } },
        400,
      );
    }
    let result: DebugActionResult;
    try {
      result = await updateDebug(debug, fullPayload);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot save settings";
      return context.json({ error: { code: "settings-save-failed", message } }, 500);
    }
    result = validateDebugActionResult(result);
    try {
      publishState();
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
    }
    return context.json(result);
  });

  return app;
}
