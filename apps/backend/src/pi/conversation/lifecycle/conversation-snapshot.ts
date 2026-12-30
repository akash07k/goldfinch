import type { ConversationState } from "contracts";
import { compactionQueue } from "../messaging/queue/compaction-queue";
import type { ConversationRuntime } from "./conversation-runtime";
import { conversationStatus } from "./conversation-status";
import type { createEditorActions } from "../../extensions/editor-actions";
import type { createQueueRecalls } from "../messaging/queue/queue-recall";
import { quitSessionName, sessionBusy } from "./quit-session";
import { transcriptPage, transcriptPageSize } from "../messaging/transcript-page";

export function conversationSnapshot(
  current: ConversationRuntime | undefined,
  retained: Map<string, ConversationRuntime>,
  recalls: ReturnType<typeof createQueueRecalls>,
  editorActions: ReturnType<typeof createEditorActions>,
  pageSize = transcriptPageSize,
  isChat?: (cwd: string) => boolean,
): ConversationState {
  const editorState = (id: string) => {
    const actions = editorActions.snapshot(id);
    return actions.length ? { editorActions: actions } : {};
  };
  const background = [...retained.values()]
    .filter((record) => record !== current)
    .map((record) => ({
      sessionId: record.manager.getSessionId(),
      cwd: record.manager.getCwd(),
      ...(isChat?.(record.manager.getCwd()) ? { kind: "chat" as const } : {}),
      sessionFile: record.manager.getSessionFile(),
      name: quitSessionName(record.manager),
      status: record.status,
      idle: Boolean(record.session?.isIdle && !sessionBusy(record)),
      waiting: record.inputs.pending().length > 0 || Boolean(record.questions?.pending().length),
      responseOutcome: record.responseOutcome,
      ...editorState(record.manager.getSessionId()),
      inputs: record.inputs.pending(),
      ...(record.questions ? { questions: record.questions.pending() } : {}),
      diagnostics: record.diagnostics,
    }));
  if (!current)
    return {
      type: "conversation-state",
      session: null,
      ...(background.length ? { background } : {}),
    };
  const { manager, inputs, session, transcript, diagnostics, status, responseOutcome } = current;
  const history = transcript?.page({ limit: pageSize });
  const fallback = history ? undefined : transcriptPage(manager, { limit: pageSize });
  const stream = transcript?.streaming();
  const pending = inputs.pending();
  const questions = current.questions?.pending() ?? [];
  return {
    type: "conversation-state",
    ...(background.length ? { background } : {}),
    session: {
      sessionId: manager.getSessionId(),
      cwd: manager.getCwd(),
      ...(isChat?.(manager.getCwd()) ? { kind: "chat" as const } : {}),
      sessionFile: manager.getSessionFile(),
      name: quitSessionName(manager),
      status,
      ...conversationStatus(current),
      idle: Boolean(session?.isIdle && !sessionBusy(current)),
      canSend: Boolean(
        session &&
        status === "ready" &&
        !current.stopping &&
        !current.navigating &&
        !current.preflighting &&
        (!session.isCompacting || current.compacting) &&
        (session.isIdle || session.isStreaming || current.compacting) &&
        pending.length === 0 &&
        !questions.length,
      ),
      recalls: recalls.snapshot(manager.getSessionId()),
      responseOutcome,
      extensionUI: current.extensionText.snapshot(),
      ...editorState(manager.getSessionId()),
      inputs: pending,
      ...(current.questions ? { questions } : {}),
      diagnostics,
      ...(session
        ? {
            queues: {
              steering: compactionQueue(current).getSteeringMessages(),
              followUp: compactionQueue(current).getFollowUpMessages(),
            },
          }
        : {}),
      entries: [
        ...(history?.entries ?? fallback!.entries.map((entry) => ({ id: entry.id, entry }))),
        ...(current.pendingShellResults ?? []).map(({ id, command, result, ...options }) => ({
          id,
          entry: {
            type: "message",
            message: { role: "bashExecution", command, ...result, ...options },
          },
        })),
      ],
      streaming: stream,
      transcriptWindow: {
        limit: pageSize,
        revision: current.historyRevision(),
        ...((history?.anchor ?? fallback?.anchor) && {
          anchor: history?.anchor ?? fallback?.anchor,
        }),
        ...((history?.before ?? fallback?.before) && {
          before: history?.before ?? fallback?.before,
        }),
      },
    },
  };
}
