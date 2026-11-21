import { isAbsolute } from "node:path";
import * as Pi from "@earendil-works/pi-coding-agent";
import {
  validateNavigationAction,
  validateSettings,
  type NavigationAction,
  type NavigationPreferences,
  type Settings,
} from "contracts";
import { Hono } from "hono";
import { inspectSessionFile, samePath } from "../../../pi/sessions/manager";

export function navigationRoute(
  getSettings: () => Settings,
  updateNavigation: (navigation: NavigationPreferences) => Promise<Settings>,
  publishState: () => void,
  reportError: (error: Error) => void,
) {
  const app = new Hono();
  app.post("/navigation", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json") {
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    }
    let action: NavigationAction;
    try {
      action = validateNavigationAction(await context.req.json());
      if (
        ("cwd" in action && !isAbsolute(action.cwd)) ||
        ("sessionFile" in action && !isAbsolute(action.sessionFile))
      ) {
        throw new Error("Navigation paths must be absolute");
      }
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid navigation preference" } },
        400,
      );
    }
    const navigation = structuredClone(
      getSettings().navigation ?? { pinnedDirectories: [], pinnedSessions: [] },
    );
    if (action.kind === "directory") {
      const index = navigation.pinnedDirectories.findIndex((cwd) => samePath(cwd, action.cwd));
      if (action.pinned && index < 0) navigation.pinnedDirectories.push(action.cwd);
      if (!action.pinned && index >= 0) navigation.pinnedDirectories.splice(index, 1);
    } else {
      const index = navigation.pinnedSessions.findIndex((entry) =>
        samePath(entry.sessionFile, action.sessionFile),
      );
      if (action.kind === "session") {
        if (action.pinned && index < 0) {
          try {
            const session = inspectSessionFile(Pi, action.sessionFile);
            if (!samePath(session.cwd, action.cwd)) {
              throw new Error("Session working directory does not match.");
            }
            if (
              !session.entries.some(
                (entry) =>
                  typeof entry === "object" &&
                  entry !== null &&
                  "type" in entry &&
                  entry.type === "message",
              )
            ) {
              throw new Error("Only sessions with saved messages can be pinned.");
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : "Cannot inspect session.";
            return context.json({ error: { code: "session-pin-failed", message } }, 422);
          }
          navigation.pinnedSessions.push({ cwd: action.cwd, sessionFile: action.sessionFile });
        }
        if (!action.pinned && index >= 0) navigation.pinnedSessions.splice(index, 1);
      } else {
        const destination = index + (action.direction === "up" ? -1 : 1);
        if (index < 0 || destination < 0 || destination >= navigation.pinnedSessions.length) {
          return context.json(
            {
              error: {
                code: "pin-move-failed",
                message: "The pin cannot be moved in that direction.",
              },
            },
            409,
          );
        }
        const [entry] = navigation.pinnedSessions.splice(index, 1);
        navigation.pinnedSessions.splice(destination, 0, entry!);
      }
    }
    let saved: Settings;
    try {
      saved = validateSettings(await updateNavigation(navigation));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot save settings";
      return context.json({ error: { code: "settings-save-failed", message } }, 500);
    }
    try {
      publishState();
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
    }
    return context.json(saved);
  });
  return app;
}
