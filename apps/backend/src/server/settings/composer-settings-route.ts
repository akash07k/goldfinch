import {
  validateComposerSendKeyAction,
  validateSettings,
  type ComposerBusySend,
  type ComposerSendKey,
  type QuestionPresentation,
  type Settings,
} from "contracts";
import { Hono } from "hono";

export function composerSettingsRoute(
  updateComposer: (
    sendKey: ComposerSendKey,
    busySend?: ComposerBusySend,
    questionPresentation?: QuestionPresentation,
  ) => Promise<Settings>,
  publishState: () => void,
  reportError: (error: Error) => void,
) {
  const app = new Hono();
  app.post("/composer", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json") {
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    }
    let sendKey: ComposerSendKey;
    let busySend: ComposerBusySend | undefined;
    let questionPresentation: QuestionPresentation | undefined;
    try {
      ({ sendKey, busySend, questionPresentation } = validateComposerSendKeyAction(
        await context.req.json(),
      ));
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid composer preference" } },
        400,
      );
    }
    let saved: Settings;
    try {
      saved = validateSettings(await updateComposer(sendKey, busySend, questionPresentation));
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
