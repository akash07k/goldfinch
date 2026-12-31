import {
  parseSessionEntries,
  SessionManager,
  type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { branchSession } from "./branch-session";
import {
  assertRetainedHistory,
  configuredSessionDirectory,
  hasConversationMessages,
} from "../../sessions/manager";
import { trackRuntimeOperation, type ConversationRuntime } from "../lifecycle/conversation-runtime";
import { settleConversation } from "../lifecycle/conversation-settle";
import { sessionBusy, sessionQueued } from "../lifecycle/quit-session";
import type { startPiSession } from "../../sessions/session";
import type { createChatWorkspaces } from "../../sessions/chat-workspace";

type Open = (
  manager: SessionManager,
  event?: SessionStartEvent,
  options?: {
    background?: boolean;
    initialSelection?: Parameters<typeof startPiSession>[0]["initialSelection"];
    prepareDestination?: () => Promise<void>;
  },
) => Promise<boolean>;

export function conversationBranch(
  retained: Map<string, ConversationRuntime>,
  assertAdmission: () => void,
  publish: () => void,
  hasPendingRecall: (sessionId: string) => boolean,
  open: Open,
  chats?: ReturnType<typeof createChatWorkspaces>,
) {
  function createBranch(
    request:
      | { sessionId: string; kind: "fresh"; name?: string }
      | { sessionId: string; kind: "clone" }
      | { sessionId: string; kind: "fork"; targetId: string; expectedLeafId: string | null },
    prepareDestination: (
      manager: SessionManager,
      selectedText: string | undefined,
    ) => Promise<void>,
    options?: {
      initialSelection?: Parameters<typeof startPiSession>[0]["initialSelection"];
      handoff?: boolean;
    },
  ) {
    assertAdmission();
    const record = retained.get(request.sessionId);
    if (
      !record?.session ||
      record.status !== "ready" ||
      record.release ||
      record.manager.getSessionId() !== request.sessionId
    )
      throw new Error("The conversation is no longer selected or ready.");
    const session = record.session;
    if (record.navigating || record.reloading || record.stopping)
      throw new Error("Wait for the conversation to settle.");
    if (request.kind !== "fresh" && hasPendingRecall(request.sessionId))
      throw new Error("Resolve recalled messages before branching.");
    const fresh = request.kind === "fresh" && !options?.handoff;
    const assertFreshAvailable = () => {
      if (sessionQueued(record, hasPendingRecall(request.sessionId)))
        throw new Error("Resolve queued or recalled messages before starting a fresh session.");
      if (
        sessionBusy({ ...record, navigating: false }) ||
        record.preflighting ||
        record.compacting ||
        record.compactionFlush ||
        record.modelChanges.size ||
        record.shellRunning ||
        record.handoff
      )
        throw new Error(
          "Wait for active work to finish or stop it before starting a fresh session.",
        );
    };
    if (fresh) assertFreshAvailable();
    const valid = () => {
      assertAdmission();
      if (
        retained.get(request.sessionId) !== record ||
        record.status !== "ready" ||
        record.session !== session ||
        record.release ||
        record.stopping
      )
        throw new Error("The source conversation changed while creating the session.");
      assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    };
    valid();
    let locked = request.kind !== "fresh" || fresh;
    if (locked) {
      record.navigating = true;
      publish();
    }
    return trackRuntimeOperation(
      record,
      Promise.resolve().then(async () => {
        try {
          if (request.kind !== "fresh") {
            await settleConversation(record, valid, () => hasPendingRecall(request.sessionId), {
              pendingMessage: "Resolve pending messages before branching.",
            });
          }
          valid();
          const leafId = record.manager.getLeafId();
          if (request.kind === "fork" && request.expectedLeafId !== leafId)
            throw new Error("History changed. Reopen the history tree.");
          const current = { getEntries: () => record.manager.getBranch() };
          if (request.kind === "clone" && (!leafId || !hasConversationMessages(current)))
            throw new Error("There is no history to clone.");
          const targetId = request.kind === "fork" ? request.targetId : leafId;
          if (request.kind === "fork" && !record.manager.getEntry(request.targetId))
            throw new Error("The selected history entry no longer exists.");
          const result =
            request.kind === "fresh"
              ? await session.extensionRunner.emit({ type: "session_before_switch", reason: "new" })
              : await session.extensionRunner.emit({
                  type: "session_before_fork",
                  entryId: targetId!,
                  position: request.kind === "fork" ? "before" : "at",
                });
          if (result?.cancel) return { status: "cancelled" as const };
          valid();
          if (fresh) assertFreshAvailable();
          if (request.kind !== "fresh" && record.manager.getLeafId() !== leafId)
            throw new Error("History changed. Reopen the history tree.");
          const model = session.model;
          const initialSelection =
            options?.initialSelection ??
            (model && {
              provider: model.provider,
              modelId: model.id,
              thinkingLevel: session.thinkingLevel,
            });
          if (!initialSelection)
            throw new Error("The source model is unavailable. Choose a model first.");
          const previousSessionFile = record.manager.getSessionFile();
          let branch: ReturnType<typeof branchSession>;
          if (request.kind === "fresh") {
            const chatWorkspaces = chats?.isChat(record.manager.getCwd()) ? chats : undefined;
            const cwd = chatWorkspaces ? await chatWorkspaces.create() : record.manager.getCwd();
            const sessionDir = chatWorkspaces
              ? configuredSessionDirectory(cwd)
              : record.manager.getCustomSessionDir();
            branch = { manager: SessionManager.create(cwd, sessionDir), selectedText: undefined };
          } else {
            branch = branchSession(
              record.manager,
              targetId!,
              request.kind === "fork" ? "before" : "at",
            );
          }
          try {
            if (locked) {
              record.navigating = false;
              locked = false;
              publish();
            }
            const started = await open(
              branch.manager,
              {
                type: "session_start",
                reason: request.kind === "fresh" ? "new" : "fork",
                previousSessionFile,
              },
              {
                background: true,
                initialSelection,
                prepareDestination: async () => {
                  if (request.kind === "fresh" && request.name)
                    branch.manager.appendSessionInfo(request.name);
                  await prepareDestination(branch.manager, branch.selectedText);
                },
              },
            );
            if (!started) throw new Error("Session startup was canceled.");
            valid();
            return {
              status: "created" as const,
              sessionId: branch.manager.getSessionId(),
              sessionFile: branch.manager.getSessionFile()!,
              cwd: branch.manager.getCwd(),
              ...(branch.selectedText !== undefined ? { selectedText: branch.selectedText } : {}),
            };
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            const path = branch.manager.getSessionFile();
            const draft = request.kind === "fork" ? " Fork text may not have been restored." : "";
            throw new Error(
              `${detail} A destination may already exist${path ? ` at ${path}` : ""}; it may not be ready to use.${draft}`,
              { cause: error },
            );
          }
        } finally {
          if (locked) {
            record.navigating = false;
            publish();
          }
        }
      }),
    );
  }

  function startHandoffDestination(
    sessionId: string,
    selection: NonNullable<Parameters<typeof startPiSession>[0]["initialSelection"]>,
    prepareDestination: (manager: SessionManager) => Promise<void>,
  ) {
    return createBranch({ sessionId, kind: "fresh" }, prepareDestination, {
      initialSelection: selection,
      handoff: true,
    });
  }

  return {
    startBranch: (
      request: Parameters<typeof createBranch>[0],
      prepareDestination: Parameters<typeof createBranch>[1],
    ) => createBranch(request, prepareDestination),
    startHandoffDestination,
  };
}
