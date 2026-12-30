import {
  validateAssistantText,
  validateChangelog,
  validateExportSessionResult,
  validateImportSessionResult,
  validateSessionTrust,
  validateSessionStats,
  validateConversationActionResult,
  validateClaimRecallResult,
  validateCommandArguments,
  validateSessionPaths,
  validateHistoryNavigationResult,
  validateHistoryStopResult,
  validateModelCatalog,
  validateOpenConversationResult,
  validateQueueRecallResult,
  validateSelectionResponse,
  validateSessionCommands,
  validateHistoryTextResult,
  validateSessionHistory,
  validateSessionBranchResult,
  validateFreshReleaseResult,
  validateHandoffResult,
  validateSessionVisits,
  validateStopConversationResult,
  validateThinkingResult,
  validateTranscriptPageResult,
  type ExportSessionRequest,
  type InputResponse,
  type CommandArgumentsRequest,
  type SessionPathsRequest,
  type HistoryNavigation,
  type HistoryLabel,
  type SessionBranch,
  type HandoffRequest,
  type HandoffDestination,
  type ModelSelection,
  type SessionModelScopeRequest,
  type OpenConversation,
  type PromptConversation,
  type ThinkingSelection,
  type TranscriptPageRequest,
} from "contracts";
import { hasDesktop } from "../platform/desktop-detection";
import { postJson, requestJson } from "../platform/http";

export async function loadTranscriptPage(request: TranscriptPageRequest) {
  const result = validateTranscriptPageResult(
    await requestJson(
      "/api/conversation/transcript-page",
      "Cannot load transcript",
      postJson(request),
    ),
  );
  if (request.direction !== "newer" && result.anchor !== request.anchor)
    throw new Error("Transcript page belongs to another view.");
  if (
    request.direction === "newer" &&
    (result.hasNewer === undefined ||
      (result.entries.length === 0 && result.hasNewer) ||
      (result.entries.length > 0 && (!result.end || result.end === request.end)))
  )
    throw new Error("Invalid newer transcript page.");
  return result;
}

export async function exportConversation(request: ExportSessionRequest) {
  const result = validateExportSessionResult(
    await requestJson("/api/conversation/export", "Cannot export session", postJson(request)),
  );
  if (result.sessionId !== request.sessionId) throw new Error("Export belongs to another session.");
  return result.path;
}

export async function prepareConversationImport(sessionId: string, path: string) {
  const result = validateImportSessionResult(
    await requestJson(
      "/api/conversation/import/prepare",
      "Cannot import session",
      postJson({ sessionId, path }),
    ),
  );
  if (result.sessionId !== sessionId) throw new Error("Import belongs to another session.");
  return { cwd: result.cwd, sessionFile: result.sessionFile };
}

export async function loadAssistantText(sessionId: string) {
  const result = validateAssistantText(
    await requestJson(
      "/api/conversation/assistant-text",
      "Cannot load assistant response",
      postJson({ sessionId }),
    ),
  );
  if (result.sessionId !== sessionId) throw new Error("Response belongs to another session.");
  return result.text;
}

export async function loadSessionStats(sessionId: string) {
  const result = validateSessionStats(
    await requestJson(
      "/api/conversation/stats",
      "Cannot load session statistics",
      postJson({ sessionId }),
    ),
  );
  if (result.sessionId !== sessionId) throw new Error("Statistics belong to another session.");
  return result;
}

export async function loadPiChangelog(sessionId: string) {
  const result = validateChangelog(
    await requestJson(
      "/api/conversation/changelog",
      "Cannot load Pi release notes",
      postJson({ sessionId }),
    ),
  );
  if (result.sessionId !== sessionId) throw new Error("Release notes belong to another session.");
  return result.text;
}

export async function loadSessionTrust(sessionId: string) {
  const result = validateSessionTrust(
    await requestJson(
      "/api/conversation/trust",
      "Cannot load project trust",
      postJson({ sessionId }),
    ),
  );
  if (result.sessionId !== sessionId) throw new Error("Trust belongs to another session.");
  return result;
}

export async function saveSessionTrust(sessionId: string, trusted: boolean) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/trust/save",
      "Cannot save project trust",
      postJson({ sessionId, trusted }),
    ),
  );
}

export async function compactConversation(sessionId: string, instructions?: string) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/compact",
      "Cannot compact conversation",
      postJson({ sessionId, ...(instructions ? { instructions } : {}) }),
    ),
  );
}

export async function clearContext(sessionId: string) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/clear",
      "Cannot clear the context",
      postJson({ sessionId }),
    ),
  );
}

export async function reloadConversation(sessionId: string) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/reload",
      "Cannot reload Pi resources",
      postJson({ sessionId }),
    ),
  );
}

export async function loadSessionCommands(sessionId: string) {
  const result = validateSessionCommands(
    await requestJson(
      "/api/conversation/commands",
      "Cannot load commands",
      postJson({ sessionId }),
    ),
  );
  if (result.sessionId !== sessionId) throw new Error("Commands belong to another session.");
  return {
    ...result,
    commands: result.commands.filter((command) => command.name !== "quit" || hasDesktop()),
  };
}

export async function loadCommandArguments(request: CommandArgumentsRequest) {
  const result = validateCommandArguments(
    await requestJson(
      "/api/conversation/commands/arguments",
      "Cannot load command argument suggestions",
      postJson(request),
    ),
  );
  if (result.sessionId !== request.sessionId)
    throw new Error("Suggestions belong to another session.");
  return result.items;
}

export async function loadSessionPaths(request: SessionPathsRequest) {
  const result = validateSessionPaths(
    await requestJson("/api/conversation/paths", "Cannot load path suggestions", postJson(request)),
  );
  if (result.sessionId !== request.sessionId)
    throw new Error("Suggestions belong to another session.");
  return { items: result.items, warnings: result.warnings };
}

export async function loadSessionHistory(sessionId: string) {
  return validateSessionHistory(
    await requestJson("/api/conversation/history", "Cannot load history", postJson({ sessionId })),
  );
}

export async function loadHistoryText(sessionId: string, targetId: string) {
  const result = validateHistoryTextResult(
    await requestJson(
      "/api/conversation/history/text",
      "Cannot copy the history entry",
      postJson({ sessionId, targetId }),
    ),
  );
  if (result.sessionId !== sessionId) throw new Error("History belongs to another session.");
  return result.text;
}

export async function createSessionBranch(request: SessionBranch) {
  return validateSessionBranchResult(
    await requestJson("/api/conversation/branch", "Cannot create session", postJson(request)),
  );
}

export async function releaseFreshSource(sessionId: string, destinationId: string) {
  return validateFreshReleaseResult(
    await requestJson(
      "/api/conversation/branch/release",
      "Cannot release the source session",
      postJson({ sessionId, destinationId }),
    ),
  );
}

export async function generateHandoff(request: HandoffRequest) {
  const result = validateHandoffResult(
    await requestJson("/api/conversation/handoff", "Cannot generate handoff", postJson(request)),
  );
  if (result.sessionId !== request.sessionId)
    throw new Error("Handoff belongs to another session.");
  return result;
}

export async function cancelHandoff(sessionId: string) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/handoff/cancel",
      "Cannot cancel handoff",
      postJson({ sessionId }),
    ),
  );
}

export async function createHandoffDestination(request: HandoffDestination) {
  return validateSessionBranchResult(
    await requestJson(
      "/api/conversation/handoff/destination",
      "Cannot create handoff destination",
      postJson(request),
    ),
  );
}

export async function navigateSessionHistory(request: HistoryNavigation) {
  return validateHistoryNavigationResult(
    await requestJson(
      "/api/conversation/history/navigate",
      "Cannot navigate history",
      postJson(request),
    ),
  );
}

export async function cancelHistorySummary(sessionId: string) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/history/cancel",
      "Cannot cancel history summarization",
      postJson({ sessionId }),
    ),
  );
}

export async function setHistoryLabel(request: HistoryLabel) {
  const result = validateSessionHistory(
    await requestJson(
      "/api/conversation/history/label",
      "Cannot save history label",
      postJson(request),
    ),
  );
  if (result.sessionId !== request.sessionId)
    throw new Error("History belongs to another session.");
  return result;
}

export async function loadConversationSelection() {
  return validateSelectionResponse(
    await requestJson("/api/conversation/selection", "Cannot load the conversation selection"),
  ).selection;
}

export async function loadSessionVisits() {
  return validateSessionVisits(
    await requestJson("/api/conversation/visits", "Cannot load recent sessions"),
  ).visits;
}

export async function openConversation(selection: OpenConversation) {
  return validateOpenConversationResult(
    await requestJson(
      "/api/conversation/open",
      "Cannot open the conversation",
      postJson(selection),
    ),
  );
}

export async function respondToInput(response: InputResponse) {
  validateConversationActionResult(
    await requestJson("/api/conversation/input", "Cannot answer the request", postJson(response)),
  );
}

export async function stopConversationForHistory(request: HistoryNavigation) {
  return validateHistoryStopResult(
    await requestJson(
      "/api/conversation/history/stop",
      "Cannot stop for history navigation",
      postJson(request),
    ),
  );
}

export async function stopConversation(sessionId: string) {
  validateStopConversationResult(
    await requestJson(
      "/api/conversation/stop",
      "Cannot stop the conversation",
      postJson({ sessionId }),
    ),
  );
}

export async function acknowledgeQueueRecall(sessionId: string, id: string) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/recall/acknowledge",
      "Cannot confirm queue recall",
      postJson({ sessionId, id }),
    ),
  );
}

export async function claimQueueRecall(sessionId: string, id: string, review: boolean) {
  return validateClaimRecallResult(
    await requestJson(
      "/api/conversation/recall/claim",
      "Cannot claim queue recall",
      postJson({ sessionId, id, review }),
    ),
  ).status;
}

export async function recallConversationQueues(sessionId: string) {
  return validateQueueRecallResult(
    await requestJson(
      "/api/conversation/recall",
      "Cannot recall queued messages",
      postJson({ sessionId }),
    ),
  ).count;
}

export async function sendConversation(prompt: PromptConversation) {
  validateConversationActionResult(
    await requestJson("/api/conversation/prompt", "Cannot send the message", postJson(prompt)),
  );
}

export async function loadModels(sessionId: string) {
  return validateModelCatalog(
    await requestJson("/api/conversation/models", "Cannot load models", postJson({ sessionId })),
  );
}

export async function setModelScope(request: SessionModelScopeRequest) {
  validateConversationActionResult(
    await requestJson(
      "/api/conversation/models/scope",
      "Cannot change the model scope",
      postJson(request),
    ),
  );
}

export async function selectModel(selection: ModelSelection) {
  validateConversationActionResult(
    await requestJson("/api/conversation/model", "Cannot change the model", postJson(selection)),
  );
}

export async function selectThinking(selection: ThinkingSelection) {
  return validateThinkingResult(
    await requestJson("/api/conversation/thinking", "Cannot change thinking", postJson(selection)),
  ).level;
}

export async function cycleThinking(sessionId: string) {
  return validateThinkingResult(
    await requestJson(
      "/api/conversation/thinking/cycle",
      "Cannot change thinking",
      postJson({ sessionId }),
    ),
  ).level;
}
