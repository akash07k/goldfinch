import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  validateAccessibilityAction,
  validateSettings,
  type AccessibilityAction,
  type Settings,
} from "contracts";
import { Hono } from "hono";

const cueFiles = {
  submission: "submission.wav",
  thinking: "thinking.wav",
  "tool-start": "tool-start.wav",
  "tool-finish": "tool-finish.wav",
  "tool-interrupted": "tool-interrupted.wav",
  queue: "queue.wav",
  completion: "completion.wav",
  stopped: "stop.wav",
  error: "error.wav",
  input: "input.wav",
  generation: "generation.wav",
} as const;

export function accessibilitySettingsRoute(
  dataRoot: string,
  update: (action: AccessibilityAction) => Promise<Settings>,
  publishState: () => void,
  reportError: (error: Error) => void,
  bundledSounds?: string,
) {
  const app = new Hono();
  async function names(directory: string) {
    try {
      return (await readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
  }
  const customSounds = join(dataRoot, "sounds");
  const themes = Promise.all([names(customSounds), bundledSounds ? names(bundledSounds) : []]).then(
    ([custom, bundled]) => ({
      themes: [...new Set([...custom, ...bundled])].sort(),
      custom: new Set(custom),
      bundled: new Set(bundled),
    }),
    (error: unknown) => ({ error: error instanceof Error ? error : new Error(String(error)) }),
  );
  app.get("/sound-themes", async (context) => {
    const result = await themes;
    if ("error" in result) {
      reportError(result.error);
      return context.json(
        { error: { code: "sound-themes-unavailable", message: "Cannot discover sound themes." } },
        500,
      );
    }
    return context.json({ themes: result.themes });
  });
  app.get("/sound", async (context) => {
    const theme = context.req.query("theme");
    const cue = context.req.query("cue");
    if (
      theme === undefined ||
      /[\\/]/u.test(theme) ||
      theme === "." ||
      theme === ".." ||
      !cue ||
      !Object.hasOwn(cueFiles, cue)
    ) {
      return context.json({ error: { code: "invalid-sound", message: "Invalid sound." } }, 400);
    }
    const result = await themes;
    if ("error" in result) {
      reportError(result.error);
      return context.json(
        { error: { code: "sound-themes-unavailable", message: "Cannot discover sound themes." } },
        500,
      );
    }
    if (!theme) return context.json({ data: null });
    const directory = result.custom.has(theme)
      ? customSounds
      : result.bundled.has(theme)
        ? bundledSounds
        : undefined;
    if (!directory) {
      return context.json({
        data: null,
        warning: `Sound theme '${theme}' was not found; using built-in sounds.`,
      });
    }
    try {
      const file = cueFiles[cue as keyof typeof cueFiles];
      return context.json({
        data: (await readFile(join(directory, theme, file))).toString("base64"),
      });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return context.json({ data: null });
      reportError(error instanceof Error ? error : new Error(String(error)));
      return context.json(
        { error: { code: "sound-unavailable", message: "Cannot read the selected sound." } },
        500,
      );
    }
  });
  app.post("/accessibility", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json") {
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    }
    let action: AccessibilityAction;
    try {
      action = validateAccessibilityAction(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid accessibility preferences" } },
        400,
      );
    }
    let saved;
    try {
      saved = validateSettings(await update(action));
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
