import type {
  AgentSession,
  ExtensionError,
  ModelRuntime,
  PromptOptions,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import type { ConversationState, QuestionFormRequest } from "contracts";
import type { createInputRequests } from "../../extensions/input";
import { createExtensionText } from "../../extensions/extension-ui";
import type { createTranscript } from "../messaging/transcript";
import { createHistoryRevision } from "../messaging/transcript-page";

export const credentialSettlementMessage = "Cannot finish waiting for Pi credential writes.";

export class CredentialSettlementError extends AggregateError {
  constructor(errors: unknown[]) {
    super(errors, credentialSettlementMessage);
  }
}

export type ConversationRuntime = {
  manager: SessionManager;
  inputs: ReturnType<typeof createInputRequests>;
  questions?: { pending: () => QuestionFormRequest[]; interruptAll: () => Promise<void> };
  interruptedToolCalls: Set<string>;
  extensionText: ReturnType<typeof createExtensionText>;
  status: "starting" | "ready" | "closed" | "failed";
  preparingDestination?: boolean;
  opening?: Promise<boolean>;
  diagnostics: NonNullable<ConversationState["session"]>["diagnostics"];
  sessionProjectTrust?: boolean;
  reloadDiagnostics?: NonNullable<ConversationState["session"]>["diagnostics"];
  session?: AgentSession;
  providerRuntime?: ModelRuntime;
  providerRefresh?: Promise<void>;
  automaticRefresh?: AbortController;
  release?: Promise<ExtensionError[]>;
  transcript?: ReturnType<typeof createTranscript>;
  historyRevision: ReturnType<typeof createHistoryRevision>;
  submissions: Set<Promise<void>>;
  modelChanges: Set<Promise<void>>;
  operations: Set<Promise<unknown>>;
  preflighting: boolean;
  preflightDone?: Promise<void>;
  reloading?: Promise<void>;
  navigating: boolean;
  navigation?: Promise<unknown>;
  handoff?: {
    controller: AbortController;
    kind: "live" | "fresh";
    phase: "waiting" | "writing";
  };
  stopping: boolean;
  stopPending?: Promise<string | undefined>;
  compacting: boolean;
  compactionMessages: Array<{
    text: string;
    mode: "steer" | "followUp";
    images?: PromptOptions["images"];
  }>;
  compactionFlush?: Promise<void>;
  compactionFlushFailed?: boolean;
  shellRunning?: boolean;
  pendingShellResults?: Array<{
    id: string;
    command: string;
    result: Awaited<ReturnType<AgentSession["executeBash"]>>;
    excludeFromContext: boolean;
    timestamp: number;
  }>;
  responseFailed?: boolean;
  responseOutcome?: NonNullable<ConversationState["session"]>["responseOutcome"];
  existedAtOpen: boolean;
  sessionFileAtOpen?: string;
};

export function annotateInterruptedTool(
  record: ConversationRuntime,
  event: Parameters<Parameters<typeof createTranscript>[1]>[0]["event"],
) {
  if (event.type === "agent_settled") record.interruptedToolCalls.clear();
  if (
    event.type === "tool_execution_end" &&
    record.interruptedToolCalls.delete(event.toolCallId) &&
    !event.isError
  )
    return { ...event, interrupted: true };
  return event;
}

export function hasPendingRequests(record: {
  inputs: { pending: () => readonly unknown[] };
  questions?: { pending: () => readonly unknown[] };
}) {
  return record.inputs.pending().length > 0 || (record.questions?.pending().length ?? 0) > 0;
}

export function createConversationRuntime(
  manager: SessionManager,
  inputs: ReturnType<typeof createInputRequests>,
  publish: () => void,
  preparingDestination: boolean,
): ConversationRuntime {
  return {
    manager,
    inputs,
    interruptedToolCalls: new Set(),
    extensionText: createExtensionText(publish),
    historyRevision: createHistoryRevision(manager),
    status: "starting",
    preparingDestination,
    diagnostics: [],
    submissions: new Set(),
    modelChanges: new Set(),
    operations: new Set(),
    preflighting: false,
    navigating: false,
    stopping: false,
    compacting: false,
    compactionMessages: [],
    existedAtOpen: Boolean(manager.getSessionFile() && existsSync(manager.getSessionFile()!)),
    sessionFileAtOpen: manager.getSessionFile(),
  };
}

export async function trackRuntimeOperation<T>(record: ConversationRuntime, pending: Promise<T>) {
  record.operations.add(pending);
  try {
    return await pending;
  } finally {
    record.operations.delete(pending);
  }
}

export function beginPreflight(record: ConversationRuntime) {
  if (record.preflightDone) throw new Error("The conversation is busy.");
  let resolve!: () => void;
  const pending = new Promise<void>((done) => (resolve = done));
  record.preflightDone = pending;
  record.preflighting = true;
  return () => {
    if (record.preflightDone !== pending) return;
    record.preflightDone = undefined;
    record.preflighting = false;
    resolve();
  };
}
