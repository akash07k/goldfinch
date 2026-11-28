import {
  validateEffectiveSystemPrompt,
  validateSystemPromptResult,
  type SystemPromptRequest,
  type SystemPromptResult,
} from "contracts";
import { postJson, requestJson } from "../../platform/http";

type Selection = Pick<SystemPromptRequest, "scope" | "file" | "sessionId">;

export async function loadEffectiveSystemPrompt(sessionId: string) {
  const result = validateEffectiveSystemPrompt(
    await requestJson(
      "/api/settings/effective-system-prompt",
      "Cannot read the current system prompt",
      postJson({ sessionId }),
    ),
  );
  if (result.sessionId !== sessionId) throw new Error("The selected conversation changed.");
  return result;
}

export async function loadSystemPrompt(selection: Selection): Promise<SystemPromptResult> {
  return validateSystemPromptResult(
    await requestJson(
      "/api/settings/system-prompt",
      "Cannot load the prompt file",
      postJson({ ...selection, action: "load" }),
    ),
  );
}

export async function changeSystemPrompt(
  request: Extract<SystemPromptRequest, { action: "save" | "remove" }>,
): Promise<void> {
  const result = await requestJson(
    "/api/settings/system-prompt",
    "Cannot change the prompt file",
    postJson(request),
  );
  if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true)
    throw new Error("Cannot confirm the prompt file change.");
}
