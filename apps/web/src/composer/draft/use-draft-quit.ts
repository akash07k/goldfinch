import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { stopConversation } from "../../conversation/conversation";
import type { DraftWriter } from "./local-draft-writer";
import { registerQuitDraft, UnsavedDraftError } from "../../platform/quit-draft";

export type SendOutcome = "accepted" | "rejected" | "uncertain";
export type PendingSend = { sessionId: string; stopOnQuit: boolean; result: Promise<SendOutcome> };

export function useDraftQuit({
  pendingSend,
  uncertainSend,
  waitForAttachments,
  attachmentSnapshot,
  writer,
  cwd,
  sessionFile,
}: {
  pendingSend: RefObject<PendingSend | undefined>;
  uncertainSend: RefObject<boolean>;
  waitForAttachments: () => Promise<void>;
  attachmentSnapshot: () => { label: string }[];
  writer: DraftWriter;
  cwd: string;
  sessionFile: string;
}) {
  const quitSend = useRef<PendingSend>(undefined);
  const settleForReplacement = useCallback(async () => {
    const outcome = await pendingSend.current?.result;
    if (outcome === "uncertain" || uncertainSend.current)
      throw new Error("The previous send needs review before reopening this draft.");
    await writer.flush();
  }, [pendingSend, uncertainSend, writer]);
  useLayoutEffect(
    () =>
      registerQuitDraft({
        async prepare() {
          quitSend.current = pendingSend.current;
          await waitForAttachments();
          const count = attachmentSnapshot().length;
          try {
            await writer.flush();
          } catch (error) {
            throw new UnsavedDraftError(error, count ? { cwd, sessionFile, count } : undefined);
          }
          if (count) return { cwd, sessionFile, count };
        },
        async settle() {
          const pending = quitSend.current;
          if (pending?.stopOnQuit && pendingSend.current === pending) {
            await stopConversation(pending.sessionId);
          }
          const outcome = await pending?.result;
          if (outcome === "uncertain" || uncertainSend.current) {
            throw new Error(
              "The previous send needs review. The draft is preserved; check the conversation before retrying.",
            );
          }
          await writer.flush();
        },
        async switch() {
          const outcome = await quitSend.current?.result;
          if (outcome === "uncertain" || uncertainSend.current) {
            throw new Error(
              "The previous send needs review. Check the conversation before switching.",
            );
          }
          try {
            await writer.flush();
          } catch (error) {
            throw new UnsavedDraftError(error);
          }
        },
      }),
    [attachmentSnapshot, cwd, pendingSend, sessionFile, uncertainSend, waitForAttachments, writer],
  );
  return settleForReplacement;
}
