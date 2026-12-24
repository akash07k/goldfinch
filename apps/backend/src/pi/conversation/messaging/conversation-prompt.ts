import { parseSessionEntries } from "@earendil-works/pi-coding-agent";
import type { Attachment, ConversationEvent } from "contracts";
import { isExtensionCommand } from "./queue/compaction-queue";
import { prepareAttachments } from "./attachments/conversation-attachments";
import { promptWithCommandErrors, validateCommand } from "./conversation-commands";
import {
  beginPreflight,
  hasPendingRequests,
  type ConversationRuntime,
} from "../lifecycle/conversation-runtime";
import { assertRetainedHistory } from "../../sessions/manager";
import { executeShell } from "./shell/conversation-shell";
import type { BackendLogger } from "../../../diagnostics/logging";

export function createConversationPrompt(
  findSession: (sessionId: string) => ConversationRuntime | undefined,
  assertAdmission: () => void,
  closed: () => boolean,
  publish: () => void,
  feedback: (
    sessionId: string,
    kind: Extract<ConversationEvent, { type: "conversation-feedback" }>["kind"],
  ) => void,
  logger?: BackendLogger,
) {
  return function prompt(
    sessionId: string,
    text: string,
    onAccepted?: () => void,
    mode: "steer" | "followUp" = "steer",
    attachments: Attachment[] = [],
  ) {
    assertAdmission();
    const record = findSession(sessionId);
    if (!record || record.manager.getSessionId() !== sessionId || !record.session) {
      throw new Error("The conversation is no longer open.");
    }
    if (
      record.status !== "ready" ||
      record.stopping ||
      record.navigating ||
      record.preflighting ||
      (record.session.isCompacting && !record.compacting) ||
      (!record.session.isIdle && !record.session.isStreaming && !record.compacting) ||
      hasPendingRequests(record)
    ) {
      throw new Error("The conversation is busy.");
    }
    assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    const session = record.session;
    text = validateCommand(session, text);
    if (text.trimStart().startsWith("!")) {
      if (attachments.length) throw new Error("Shell commands cannot receive attachments.");
      return executeShell(
        record,
        text.trimStart(),
        () => {
          onAccepted?.();
          feedback(sessionId, "submission");
        },
        publish,
      );
    }
    const queuedKind = mode === "steer" ? "steering-queued" : "follow-up-queued";
    const refuseWhileHeld = () => {
      // Held messages stop delivery, so anything queued behind them would never be sent.
      if (record.compactionFlushFailed)
        throw new Error("Queued messages are held. Press Alt+Q to recall them, then send again.");
    };
    if (record.compacting && !isExtensionCommand(record, text) && !attachments.length) {
      refuseWhileHeld();
      record.compactionMessages.push({ text, mode });
      logger?.debug("Session queue changed");
      onAccepted?.();
      feedback(sessionId, queuedKind);
      publish();
      return Promise.resolve();
    }
    let accepted = false;
    const finishPreflight = beginPreflight(record);
    const pending = Promise.resolve()
      .then(async () => {
        if (record.stopping) return;
        const acknowledge = (disposition?: "handled" | "started" | "queued") => {
          if (accepted || (record.stopping && disposition !== "queued")) return;
          accepted = true;
          finishPreflight();
          onAccepted?.();
          feedback(sessionId, disposition === "queued" ? queuedKind : "submission");
          publish();
        };
        const { images, paths } = attachments.length
          ? await prepareAttachments(attachments)
          : { images: [], paths: [] };
        if (record.stopping) return;
        if (images.length && session.settingsManager.getBlockImages())
          throw new Error("Image attachments are blocked by Pi settings. Remove them to send.");
        if (images.length && !session.model?.input.includes("image"))
          throw new Error("The selected model does not support image attachments.");
        if (images.length && isExtensionCommand(record, text))
          throw new Error("Extension commands cannot receive image attachments.");
        if (paths.length) {
          const separator = !text ? "" : text.startsWith("/") ? " " : "\n\n";
          text += separator + paths.join("\n\n");
        }
        if (record.compacting && !isExtensionCommand(record, text)) {
          refuseWhileHeld();
          record.compactionMessages.push({
            text,
            mode,
            ...(images.length ? { images } : {}),
          });
          logger?.debug("Session queue changed");
          acknowledge("queued");
          return;
        }
        await promptWithCommandErrors(session, text, {
          preflightResult: acknowledge,
          streamingBehavior: mode,
          ...(images.length ? { images } : {}),
        });
        acknowledge();
      })
      .catch((error: unknown) => {
        if (accepted && !closed()) {
          record.diagnostics.push({
            type: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
        throw error;
      })
      .finally(() => {
        record.submissions.delete(pending);
        finishPreflight();
        publish();
      });
    record.submissions.add(pending);
    publish();
    return pending;
  };
}
