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
    const invalid = (message: string) =>
      context.json({ error: { code: "invalid-request", message } }, 400);
    let roots: string[];
    try {
      ({ roots } = validateSessionRootsAction(await context.req.json()));
    } catch {
      return invalid("Session storage roots must be distinct absolute paths");
    }
    for (const [index, root] of roots.entries()) {
      if (!isAbsolute(root))
        return invalid(`Folder ${index + 1} in the list must be an absolute path.`);
      if (roots.slice(0, index).some((other) => samePath(root, other)))
        return invalid(`Folder ${index + 1} in the list repeats an earlier folder.`);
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
