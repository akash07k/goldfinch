import { isAbsolute } from "node:path";
import { validateSessionRootsAction, validateSettings, type Settings } from "contracts";
import { Hono } from "hono";
import { samePath } from "../../../pi/sessions/manager";

export function sessionRootsRoute(
  updateRoots: (roots: string[]) => Promise<Settings>,
  publishState: () => void,
  reportError: (error: Error) => void,
  refresh: () => void,
) {
  const app = new Hono();
  app.post("/session-roots", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json") {
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    }
    let roots: string[];
    try {
      ({ roots } = validateSessionRootsAction(await context.req.json()));
      if (
        roots.some(
          (root, index) =>
            !isAbsolute(root) || roots.slice(0, index).some((other) => samePath(root, other)),
        )
      ) {
        throw new Error("Invalid session storage roots");
      }
    } catch {
      return context.json(
        {
          error: {
            code: "invalid-request",
            message: "Session storage roots must be distinct absolute paths",
          },
        },
        400,
      );
    }
    let saved: Settings;
    try {
      saved = validateSettings(await updateRoots(roots));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot save settings";
      return context.json({ error: { code: "settings-save-failed", message } }, 500);
    }
    try {
      publishState();
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
    }
    refresh();
    return context.json(saved);
  });
  return app;
}
