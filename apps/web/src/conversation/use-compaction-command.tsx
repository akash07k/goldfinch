import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { compactConversation, stopConversation } from "./conversation";
import type { DraftWriter } from "../composer/draft/local-draft-writer";
import { focusMessageBoxWhenRemoved } from "../composer/focus-when-removed";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { HttpError } from "../platform/http";
import { writeClipboardText } from "../platform/clipboard";
import { registerQuitDraft, UnsavedDraftError } from "../platform/quit-draft";
import { useSessionReferences } from "../sessions/session-references";

type Pending = { sessionId: string; done: Promise<void> };
type Failure = { command: string; detail: string };

export function useCompactionCommand({
  latestRef,
  revisionRef,
  mounted,
  active,
  writer,
  setText,
  setSendError,
}: {
  latestRef: RefObject<string>;
  revisionRef: RefObject<number>;
  mounted: RefObject<boolean>;
  active: RefObject<boolean>;
  writer: DraftWriter;
  setText: (text: string) => void;
  setSendError: (message: string) => void;
}) {
  const references = useSessionReferences();
  const pending = useRef<Pending>(undefined);
  const quitPending = useRef<Pending>(undefined);
  const failed = useRef<Failure>(undefined);
  const [failure, setFailure] = useState<Failure>();
  const [copyError, setCopyError] = useState("");

  function assertResolved() {
    if (pending.current) throw new Error("Wait for compaction to finish.");
    if (failed.current) throw new Error("Resolve the failed compaction command first.");
  }

  useLayoutEffect(
    () =>
      registerQuitDraft({
        async prepare() {
          if (failed.current) throw new Error("Resolve the failed compaction command first.");
          quitPending.current = pending.current;
        },
        async settle() {
          const operation = quitPending.current;
          if (operation && pending.current === operation)
            await stopConversation(operation.sessionId);
          await operation?.done;
          await writer.flush();
          if (failed.current) throw new Error("Resolve the failed compaction command first.");
        },
        async switch() {
          await quitPending.current?.done;
          try {
            await writer.flush();
          } catch (error) {
            throw new UnsavedDraftError(error);
          }
          if (failed.current) throw new Error("Resolve the failed compaction command first.");
        },
      }),
    [writer],
  );

  function replace(text: string) {
    latestRef.current = text;
    revisionRef.current++;
    setText(text);
    writer.update(text);
  }

  function start(sessionId: string, command: string, instructions?: string) {
    const sessionLabel = references.capture(sessionId);
    try {
      assertResolved();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setSendError(message);
      toastForeground(message, "error");
      return;
    }
    replace("");
    const clearedRevision = revisionRef.current;
    setSendError("");
    const operation: Pending = { sessionId, done: Promise.resolve() };
    pending.current = operation;
    operation.done = compactConversation(sessionId, instructions)
      .then(
        () => {
          if (!mounted.current) return;
          if (active.current) announceForeground("Compaction complete.");
          else toastForeground(`Compaction completed in session ${sessionLabel()}.`, "success");
        },
        (error: unknown) => {
          if (!mounted.current) return;
          const detail =
            error instanceof Error ? error.message : "Cannot compact the conversation.";
          const message =
            error instanceof HttpError && (error.status === 400 || error.status === 409)
              ? detail
              : `${detail} Compaction outcome is uncertain; check the conversation before retrying.`;
          if (!writer.isPaused() && revisionRef.current === clearedRevision) {
            replace(command);
            setSendError(`Compaction failed: ${message}`);
          } else {
            failed.current = { command, detail: message };
            setFailure(failed.current);
          }
          toastForeground(
            active.current
              ? `Compaction failed: ${message}`
              : `Compaction in session ${sessionLabel()}: ${message}`,
            "error",
          );
        },
      )
      .finally(() => {
        if (pending.current === operation) pending.current = undefined;
      });
  }

  async function copy() {
    if (!failed.current) return;
    setCopyError("");
    try {
      if (!(await writeClipboardText(failed.current.command))) return;
      announceForeground("Compaction command copied.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Cannot copy the command.";
      setCopyError(message);
      toastForeground(message, "error");
    }
  }

  function dismiss() {
    failed.current = undefined;
    setFailure(undefined);
    setCopyError("");
  }

  const recovery = failure && (
    <div>
      <p>{failure.detail}</p>
      <p>The failed command is kept separately so it does not overwrite your newer draft:</p>
      <code>{failure.command}</code>
      <div>
        <Button type="button" onClick={() => void copy()}>
          Copy command
        </Button>
        <Button ref={focusMessageBoxWhenRemoved} type="button" onClick={dismiss}>
          Dismiss failed command
        </Button>
      </div>
      {copyError && <p>{copyError}</p>}
    </div>
  );
  return { start, assertResolved, recovery };
}
