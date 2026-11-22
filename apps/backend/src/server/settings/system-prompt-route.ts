import { getAgentDir } from "@earendil-works/pi-coding-agent";
import {
  validateEffectiveSystemPrompt,
  validateEffectiveSystemPromptRequest,
  validateSystemPromptRequest,
  validateSystemPromptResult,
} from "contracts";
import { Hono } from "hono";
import { join } from "node:path";
import type { createConversation } from "../../pi/conversation/conversation";
import { EffectivePromptUnavailableError } from "../../pi/conversation/messaging/conversation-commands";
import {
  createSystemPromptFiles,
  SystemPromptBusyError,
  SystemPromptChangedError,
} from "../../pi/prompts/system-prompt-file";
import { FileTargetUnavailableError } from "../../storage/versioned-file";

type Conversation = Pick<
  ReturnType<typeof createConversation>,
  "assertAdmission" | "hasRetained" | "snapshot" | "trust" | "effectiveSystemPrompt"
>;

export function systemPromptRoute(
  conversation: Conversation,
  agentDir = getAgentDir,
  selectedView?: (controller: string | undefined) => string | null | undefined,
) {
  const app = new Hono();
  const files = createSystemPromptFiles();

  app.post("/effective-system-prompt", async (context) => {
    context.header("Cache-Control", "no-store");
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let sessionId: string;
    try {
      ({ sessionId } = validateEffectiveSystemPromptRequest(await context.req.json()));
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid conversation selection." } },
        400,
      );
    }
    const selected = selectedView
      ? selectedView(context.req.header("x-goldfinch-controller"))
      : conversation.snapshot().session?.sessionId;
    if (selected !== sessionId)
      return context.json(
        {
          error: {
            code: "prompt-unavailable",
            message: "The selected conversation is unavailable. Reopen it and try again.",
          },
        },
        409,
      );
    try {
      return context.json(
        validateEffectiveSystemPrompt(conversation.effectiveSystemPrompt(sessionId)),
      );
    } catch (error) {
      if (!(error instanceof EffectivePromptUnavailableError))
        return context.json(
          { error: { code: "prompt-failed", message: "Cannot read the current system prompt." } },
          500,
        );
      return context.json(
        {
          error: {
            code: "prompt-unavailable",
            message: "The selected conversation is unavailable. Reopen it and try again.",
          },
        },
        409,
      );
    }
  });

  app.post("/system-prompt", async (context) => {
    context.header("Cache-Control", "no-store");
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let request: ReturnType<typeof validateSystemPromptRequest>;
    try {
      request = validateSystemPromptRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid system prompt selection." } },
        400,
      );
    }

    try {
      conversation.assertAdmission();
    } catch {
      return context.json(
        {
          error: { code: "system-prompt-unavailable", message: "Goldfinch is preparing to quit." },
        },
        409,
      );
    }

    try {
      let session = conversation.snapshot().session;
      if (request.scope === "project") {
        const selected = selectedView
          ? selectedView(context.req.header("x-goldfinch-controller"))
          : session?.sessionId;
        if (
          !request.sessionId ||
          selected !== request.sessionId ||
          (!conversation.hasRetained(request.sessionId) && session?.sessionId !== request.sessionId)
        )
          return context.json(
            { error: { code: "session-changed", message: "The selected conversation changed." } },
            409,
          );
        session = conversation.snapshot(request.sessionId).session;
      }
      const activeTrusted =
        request.scope === "project" && session?.status === "ready"
          ? conversation.trust(session.sessionId).activeTrusted
          : null;
      const directory =
        request.scope === "project" && session ? join(session.cwd, ".pi") : agentDir();
      const path = join(
        directory,
        request.file === "replacement" ? "SYSTEM.md" : "APPEND_SYSTEM.md",
      );
      if (request.action === "load") {
        return context.json(
          validateSystemPromptResult({
            scope: request.scope,
            file: request.file,
            ...(request.scope === "project" ? { sessionId: request.sessionId } : {}),
            path,
            ...(await files.load(path)),
            activeTrusted,
          }),
        );
      }
      if (request.action === "save") await files.save(path, request.revision, request.content);
      else await files.remove(path, request.revision);
      return context.json({ ok: true });
    } catch (error) {
      if (error instanceof SystemPromptChangedError)
        return context.json(
          { error: { code: "system-prompt-conflict", message: error.message } },
          409,
        );
      if (error instanceof SystemPromptBusyError)
        return context.json({ error: { code: "system-prompt-busy", message: error.message } }, 409);
      const message =
        error instanceof FileTargetUnavailableError
          ? error.message
          : "Cannot access the prompt file. Check its location and permissions.";
      return context.json({ error: { code: "system-prompt-failed", message } }, 422);
    }
  });
  return app;
}
