import {
  parseSessionEntries,
  SessionManager,
  type SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import type { ConversationEvent, InputResponse } from "contracts";
import { commandActions } from "../extensions/command-actions";
import { createExtensionUI } from "../extensions/extension-ui";
import { createInputRequests } from "../extensions/input";
import type { createQuestionRequests } from "../extensions/question-requests";
import { attachQuestionSession } from "./questions/conversation-question-session";
import { questionActions } from "./questions/question-actions";
import { createQuestionRelay as createRelay } from "./questions/question-relay";
import { createQuestionRelayTools } from "./questions/question-relay-tools";
import { restoreRecordedQuestions } from "./questions/question-recorded-history";
import { createTranscript } from "./messaging/transcript";
import {
  transcriptPage,
  transcriptPageAfter,
  transcriptPageSize,
} from "./messaging/transcript-page";
import {
  assertRetainedHistory,
  hasConversationMessages,
  retainedHistory,
  samePath,
} from "../sessions/manager";
import { createQueueRecalls } from "./messaging/queue/queue-recall";
import { quitSessionName, sessionBusy, sessionQueued } from "./lifecycle/quit-session";
import {
  CredentialSettlementError,
  annotateInterruptedTool,
  createConversationRuntime,
  type ConversationRuntime as Current,
} from "./lifecycle/conversation-runtime";
import { releaseConversationRuntime, stopConversationRuntime } from "./lifecycle/conversation-stop";
import { compactionQueue, flushCompactionQueue } from "./messaging/queue/compaction-queue";
import { conversationSnapshot } from "./lifecycle/conversation-snapshot";
import { conversationModels } from "./models/conversation-models";
import { conversationHistory } from "./history/conversation-history";
import { createSessionDeletion } from "./deletion/conversation-deletion";
import { createCommandServices } from "./messaging/conversation-commands";
import { createConversationPrompt } from "./messaging/conversation-prompt";
import { createProviderRefresh } from "./refresh/conversation-provider-refresh";
import { createEditorActions } from "../extensions/editor-actions";
import { retainedSessions } from "./lifecycle/conversation-retained";
import { conversationBranch } from "./branch/conversation-branch";
import { conversationHandoff } from "./handoff/conversation-handoff";
import { projectTrustPrompt } from "./lifecycle/conversation-project-trust";
import { publishContextUsage, recordResponseOutcome } from "./lifecycle/conversation-status";
import type { startPiSession } from "../sessions/session";
import type { BackendLogger } from "../../diagnostics/logging";
import type { createChatWorkspaces } from "../sessions/chat-workspace";

export function createConversation(
  publish: (event: ConversationEvent) => void,
  reportError: (error: Error) => void,
  logger?: BackendLogger,
  autoRefresh: () => boolean = () => true,
  questions?: ReturnType<typeof createQuestionRequests>,
  transcriptLimit: () => number = () => transcriptPageSize,
  chats?: ReturnType<typeof createChatWorkspaces>,
) {
  let current: Current | undefined;
  const retained = new Map<string, Current>();
  const isChat = chats ? (cwd: string) => chats.isChat(cwd) : undefined;
  const relay = questions && createRelay(questions, retained, () => !closed && !finalizingQuit);
  const retainedSession = retainedSessions(
    retained,
    () => current,
    () => send(snapshot()),
    assertAdmission,
    (id) => recalls.hasPending(id),
    (id) => editorActions.assertSettled(id),
  );
  const editorActions = createEditorActions(
    (sessionId) => retained.get(sessionId),
    () => send(snapshot()),
  );
  const providerRefresh = createProviderRefresh(
    retained,
    () => send(snapshot()),
    autoRefresh,
    send,
  );
  const recalls = createQueueRecalls(
    (sessionId) => {
      assertAdmission();
      const record = retained.get(sessionId);
      if (!record?.session || record.status === "failed")
        throw new Error("The conversation is no longer open.");
      return compactionQueue(record);
    },
    () => send(snapshot()),
  );
  const openings = new Set<Promise<boolean>>();
  const credentialSettlements = new Set<() => Promise<void>>();
  let closing: Promise<void> | undefined;
  let closed = false;
  let preparingQuit = false;
  let finalizingQuit = false;
  let warnedQuestions = false;
  let editorQuitToken: string | undefined;
  const deletion = createSessionDeletion(
    retained,
    assertAdmission,
    () => send(snapshot()),
    (sessionId, message) =>
      send({ type: "conversation-notice", sessionId, message, level: "error" }),
    recalls.hasPending,
    editorActions.assertSettled,
  );
  const commandServices = createCommandServices(
    retained,
    assertAdmission,
    () => send(snapshot()),
    recalls.hasPending,
    retainedSession.assertExportLocation,
    (id, cwd, sessionFile) => {
      const manager = SessionManager.open(sessionFile, undefined, cwd);
      if (manager.getSessionId() !== id) throw new Error("The imported session changed.");
      assertCanOpen(manager);
    },
  );
  const prompt = createConversationPrompt(
    (sessionId) => retained.get(sessionId),
    assertAdmission,
    () => closed,
    () => send(snapshot()),
    (sessionId, kind) => send({ type: "conversation-feedback", sessionId, kind }),
    logger,
  );
  const models = conversationModels(
    () => current,
    retained,
    assertAdmission,
    () => send(snapshot()),
  );
  const history = conversationHistory(
    retained,
    assertAdmission,
    (event) => send(event ?? snapshot()),
    recalls.hasPending,
    stop,
  );

  function assertAdmission() {
    if (closed || preparingQuit) throw new Error("The conversation is preparing to quit.");
  }

  function prepareQuit() {
    assertAdmission();
    preparingQuit = true;
    editorQuitToken = randomUUID();
    const sessions = [...retained.values()]
      .filter(
        (record) =>
          sessionBusy(record) ||
          record.modelChanges.size > 0 ||
          record.operations.size > 0 ||
          queued(record),
      )
      .map((record) => {
        const name = quitSessionName(record.manager);
        return {
          sessionId: record.manager.getSessionId(),
          cwd: record.manager.getCwd(),
          ...(name ? { name } : {}),
          ...(queued(record) ? { queued: true } : {}),
        };
      });
    warnedQuestions = sessions.length > 0;
    return sessions;
  }

  const queued = (record: Current) =>
    sessionQueued(record, recalls.hasPending(record.manager.getSessionId()));

  function cancelQuit() {
    if (!preparingQuit || closed) throw new Error("No Quit confirmation is pending.");
    preparingQuit = false;
    finalizingQuit = false;
    warnedQuestions = false;
    editorQuitToken = undefined;
    editorActions.cancelShutdown();
  }

  function snapshot(sessionId?: string) {
    if (sessionId === undefined)
      return conversationSnapshot(
        current,
        retained,
        recalls,
        editorActions,
        transcriptLimit(),
        isChat,
      );
    const record =
      current?.manager.getSessionId() === sessionId ? current : retained.get(sessionId);
    if (!record) throw new Error("The conversation is no longer open.");
    return conversationSnapshot(
      record,
      retained,
      recalls,
      editorActions,
      transcriptLimit(),
      isChat,
    );
  }

  function send(event: ConversationEvent) {
    if (closed) return;
    try {
      publish(event);
    } catch (error) {
      reportError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  function assertCanOpen(manager: SessionManager) {
    assertAdmission();
    const sessionId = manager.getSessionId();
    const sessionFile = manager.getSessionFile();
    if (sessionFile) deletion.assertNotDeleting(sessionFile, sessionId);
    const existing = retained.get(sessionId);
    if (existing?.preparingDestination)
      throw new Error("Wait for the new session and its draft to finish preparing.");
    if (existing?.status === "failed" && existing.release)
      throw new Error("The session could not be safely released. Restart before reopening.");
    if (existing?.release && existing.status !== "closed")
      throw new Error("The session is still closing.");
    for (const record of retained.values()) {
      const file = record.manager.getSessionFile();
      if (
        (record === existing &&
          (!samePath(record.manager.getCwd(), manager.getCwd()) ||
            Boolean(file) !== Boolean(sessionFile) ||
            (file && sessionFile && !samePath(file, sessionFile)))) ||
        (record !== existing && file && sessionFile && samePath(file, sessionFile))
      ) {
        throw new Error("The session is already retained with a different identity.");
      }
    }
    if (existing)
      assertRetainedHistory({ parseSessionEntries }, existing.manager, existing.existedAtOpen);
    return existing;
  }

  function open(
    manager: SessionManager,
    sessionStartEvent?: SessionStartEvent,
    options?: {
      background?: boolean;
      initialSelection?: Parameters<typeof startPiSession>[0]["initialSelection"];
      prepareDestination?: () => Promise<void>;
    },
  ) {
    const existing = assertCanOpen(manager);
    if (existing && options?.background)
      throw new Error("The destination session is already open.");
    if (
      existing &&
      (existing.status === "starting" ||
        existing.status === "ready" ||
        (existing.status === "failed" && editorActions.snapshot(manager.getSessionId()).length))
    ) {
      if (existing !== current) {
        current = existing;
        send(snapshot());
      }
      if (existing.opening) return existing.opening;
      if (existing.status === "starting") throw new Error("The conversation is still starting.");
      return Promise.resolve(true);
    }
    const sessionId = manager.getSessionId();
    const providerRevision = providerRefresh.revision();
    if (existing) retained.delete(sessionId);
    const previous = current;
    const inputs = createInputRequests(
      manager.getSessionId(),
      () => send(snapshot()),
      () => !record.stopping,
    );
    const record = createConversationRuntime(
      manager,
      inputs,
      () => send(snapshot()),
      Boolean(options?.prepareDestination),
    );
    const questionTool =
      questions &&
      attachQuestionSession(
        record,
        questions,
        () => send(snapshot()),
        () => !closed && !finalizingQuit,
      );
    if (!options?.background) current = record;
    retained.set(sessionId, record);
    providerRefresh.prepare(record);
    logger?.debug("Session startup started");
    send(snapshot());

    const unsupportedFeatures = new Set<string>();
    const notify = (message: string, level: "info" | "warning" | "error" = "info") =>
      send({ type: "conversation-notice", sessionId, message, level });
    const unsupported = (feature: string) => {
      if (unsupportedFeatures.has(feature)) return;
      unsupportedFeatures.add(feature);
      record.diagnostics.push({
        type: "warning",
        message: `Extension ${feature} is not supported in Goldfinch.`,
      });
      send(snapshot());
    };
    const pending = (async () => {
      try {
        await options?.prepareDestination?.();
        if (options?.prepareDestination) assertAdmission();
        if (questions) await restoreRecordedQuestions(manager, questions, reportError);
        const { startPiSession } = await import("../sessions/session");
        const result = await startPiSession({
          sessionManager: manager,
          chat: chats?.isChat(manager.getCwd()),
          sessionStartEvent,
          initialSelection: options?.initialSelection,
          askUserTool: questionTool,
          questionRelayTools: relay && createQuestionRelayTools(relay, sessionId),
          onCredentialWrites: (settle) => credentialSettlements.add(settle),
          onModelRuntime: (runtime) =>
            providerRefresh.initialize(record, runtime, providerRevision),
          askProjectTrust: projectTrustPrompt(record),
          bindings: (session) => {
            record.session = session;
            record.transcript = createTranscript(
              session,
              (event) => {
                logger?.payload("Conversation event", { sessionId, event });
                if (event.event.type === "compaction_start") record.compacting = true;
                if (event.event.type === "compaction_end") {
                  record.compacting = false;
                  if (event.event.aborted) {
                    notify(
                      session.pendingMessageCount || record.compactionMessages.length
                        ? "Compaction canceled. Queued messages may start new work."
                        : "Compaction canceled.",
                    );
                  } else if (event.event.errorMessage && event.event.reason !== "manual") {
                    // Manual compaction failures are already reported by the command itself.
                    notify(event.event.errorMessage, "error");
                  }
                  flushCompactionQueue(
                    record,
                    event.event.willRetry,
                    recalls,
                    () => closed,
                    () => send(snapshot()),
                    () => notify("Sending queued messages after compaction."),
                    reportError,
                  );
                }
                if (event.event.type === "agent_start") record.responseFailed = false;
                if (event.event.type === "message_end" && event.event.message.role === "assistant")
                  record.responseFailed = event.event.message.stopReason === "error";
                if (event.event.type === "agent_settled")
                  recordResponseOutcome(record, event.event.aborted, logger);
                if (event.event.type === "queue_update") logger?.debug("Session queue changed");
                if (
                  record.stopping &&
                  (event.event.type === "agent_start" || event.event.type === "compaction_start")
                ) {
                  void session.abort().catch((error: unknown) => {
                    const failure = error instanceof Error ? error : new Error(String(error));
                    record.diagnostics.push({ type: "error", message: failure.message });
                    reportError(failure);
                    send(snapshot());
                  });
                }
                const wireEvent = annotateInterruptedTool(record, event.event);
                send({ type: "conversation-event", ...event, event: wireEvent });
                if (event.event.type === "message_end")
                  publishContextUsage(
                    record,
                    () => !closed && retained.get(sessionId) === record,
                    send,
                    reportError,
                  );
                if (event.event.type === "agent_settled") send(snapshot());
                if (
                  event.event.type === "thinking_level_changed" ||
                  event.event.type === "queue_update" ||
                  event.event.type === "compaction_start" ||
                  event.event.type === "compaction_end"
                )
                  send(snapshot());
                if (event.event.type === "agent_start" && !record.submissions.size)
                  send(snapshot());
                if (event.event.type === "agent_settled" && !record.submissions.size) {
                  void session.waitForIdle().then(
                    () => {
                      if (!record.submissions.size) send(snapshot());
                    },
                    (error: unknown) => {
                      const failure = error instanceof Error ? error : new Error(String(error));
                      record.diagnostics.push({ type: "error", message: failure.message });
                      reportError(failure);
                      send(snapshot());
                    },
                  );
                }
              },
              (error) => {
                record.diagnostics.push({ type: "error", message: error.message });
                reportError(error);
                send(snapshot());
              },
            );
            send(snapshot());
            return {
              mode: "rpc",
              ...commandActions(session, unsupported),
              uiContext: createExtensionUI(
                inputs,
                (message, level) => {
                  if (level === "error") {
                    logger?.error("Extension reported an error");
                    record.diagnostics.push({ type: "error", message });
                    send(snapshot());
                  } else {
                    notify(message, level);
                  }
                },
                (method) => unsupported(`UI ${method}`),
                () => session.extensionRunner.getUIContext().theme,
                (method, text) => {
                  try {
                    if (closed || record.release || retained.get(sessionId) !== record)
                      throw new Error("The owning session is shutting down.");
                    editorActions.enqueue(sessionId, method, text);
                  } catch (error) {
                    reportError(error instanceof Error ? error : new Error(String(error)));
                    throw error;
                  }
                },
                record.extensionText,
              ),
              onError: ({ extensionPath, error }) => {
                logger?.error("Extension execution failed");
                record.diagnostics.push({
                  type: "error",
                  message: `Extension "${extensionPath}": ${error}`,
                });
                send(snapshot());
              },
            };
          },
        });
        if (!result) {
          logger?.debug("Session startup canceled");
          inputs.close();
          if (current !== record || previous) {
            record.status = "failed";
            record.diagnostics.push({ type: "error", message: "Session startup was canceled." });
            if (options?.background) retained.delete(sessionId);
          } else {
            retained.delete(sessionId);
            current = undefined;
          }
          send(snapshot());
          return false;
        }
        if (closed) return false;
        record.diagnostics.push(...result.diagnostics);
        record.reloadDiagnostics = result.resourceDiagnostics;
        record.preparingDestination = false;
        providerRefresh.opened(record);
        logger?.debug("Session startup completed");
        send(snapshot());
        return true;
      } catch (error) {
        logger?.debug("Session startup failed");
        record.transcript?.close();
        record.transcript = undefined;
        record.session = undefined;
        record.status = "failed";
        record.preparingDestination = false;
        if (options?.background && !editorActions.snapshot(sessionId).length)
          retained.delete(sessionId);
        inputs.close();
        record.diagnostics.push({
          type: "error",
          message: error instanceof Error ? error.message : String(error),
        });
        send(snapshot());
        throw error;
      }
    })();
    record.opening = pending;
    openings.add(pending);
    return pending.finally(() => {
      record.opening = undefined;
      openings.delete(pending);
    });
  }

  function respond({ sessionId, id, value }: InputResponse) {
    const record = retained.get(sessionId);
    if (!record) throw new Error("The conversation is no longer open.");
    record.inputs.respond(sessionId, id, value);
  }

  function stop(sessionId: string, owner: string | null = null) {
    const record = retained.get(sessionId);
    if (!record) throw new Error("The conversation is no longer open.");
    return stopConversationRuntime(
      record,
      recalls,
      () => preparingQuit,
      () => closed,
      () => send(snapshot()),
      owner,
    );
  }

  function close() {
    return (closing ??= (async () => {
      closed = true;
      relay?.close();
      for (const record of retained.values()) {
        providerRefresh.close(record);
        record.inputs.close();
      }
      const errors: unknown[] = [];
      const results = await Promise.allSettled(openings);
      for (const result of results) if (result.status === "rejected") errors.push(result.reason);
      const releasing = Promise.allSettled(
        [...retained.values()].flatMap((record) => (record.release ? [record.release] : [])),
      );
      for (const record of retained.values()) {
        if (record.release) continue;
        try {
          await releaseConversationRuntime(record);
        } catch (error) {
          errors.push(error);
        }
      }
      for (const result of await releasing)
        if (result.status === "rejected") errors.push(result.reason);
      const credentialResults = await Promise.allSettled(
        [...credentialSettlements].map((settle) => Promise.resolve().then(settle)),
      );
      let credentialFailure = false;
      for (const result of credentialResults) {
        if (result.status === "rejected") {
          credentialFailure = true;
          errors.push(result.reason);
        }
      }
      if (credentialFailure) throw new CredentialSettlementError(errors);
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Cannot close retained sessions");
    })());
  }

  return {
    ...models,
    ...deletion,
    ...history,
    ...conversationHandoff(retained, assertAdmission, () => send(snapshot()), recalls.hasPending),
    ...conversationBranch(
      retained,
      assertAdmission,
      () => send(snapshot()),
      recalls.hasPending,
      open,
      chats,
    ),
    ...commandServices,
    refreshProviderModels: (provider?: string, signal?: AbortSignal) =>
      providerRefresh.changed(provider, signal),
    cancelAutomaticRefresh: () => providerRefresh.cancel(),
    forgetDeleted(token: string) {
      const record = deletion.forgetDeleted(token);
      if (record && current === record) current = undefined;
      send(snapshot());
    },
    snapshot,
    transcriptPage(sessionId: string, anchor: string, end: string, limit: number, newer = false) {
      const record = retained.get(sessionId);
      if (!record) throw new Error("The conversation is no longer open.");
      const options = { limit, anchor, end };
      if (newer) {
        if (record.transcript) return record.transcript.pageAfter(options);
        const page = transcriptPageAfter(record.manager, options);
        return { ...page, entries: page.entries.map((entry) => ({ id: entry.id, entry })) };
      }
      if (record.transcript) return record.transcript.page(options);
      const page = transcriptPage(record.manager, options);
      return { ...page, entries: page.entries.map((entry) => ({ id: entry.id, entry })) };
    },
    open,
    prompt,
    respond,
    ...questionActions(questions),
    stop,
    recallQueues(sessionId: string, owner: string | null = null) {
      const file = retained.get(sessionId)?.manager.getSessionFile();
      if (file) deletion.assertNotDeleting(file, sessionId);
      return recalls.capture(sessionId, owner);
    },
    claimRecall: recalls.claim,
    acknowledgeRecall: recalls.acknowledge,
    claimEditorAction: editorActions.claim,
    acknowledgeEditorAction: editorActions.acknowledge,
    assertEditorUpdatesSettled: editorActions.assertSettled,
    editorQuitToken() {
      if (!preparingQuit || closed || !editorQuitToken)
        throw new Error("No Quit confirmation is pending.");
      return editorQuitToken;
    },
    finishEditorQuit(token: string) {
      if (!preparingQuit || closed || !editorQuitToken || token !== editorQuitToken)
        throw new Error("The Quit confirmation has changed.");
      if (
        !warnedQuestions &&
        [...retained.values()].some((record) => Boolean(record.questions?.pending().length))
      )
        throw new Error("A question arrived while quitting. Cancel and try quitting again.");
      editorActions.prepareShutdown();
      finalizingQuit = true;
    },
    assertAdmission,
    assertCanOpen,
    ...retainedSession,
    hasRetained: (sessionId: string) => retained.has(sessionId),
    currentNeverSent: () => Boolean(current && !hasConversationMessages(current.manager)),
    retainedHistory: () => retainedHistory(retained.values()),
    retainedCwds: () => [...retained.values()].map((record) => record.manager.getCwd()),
    prepareQuit,
    cancelQuit,
    close,
  };
}
