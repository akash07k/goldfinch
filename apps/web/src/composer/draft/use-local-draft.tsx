import { useLayoutEffect, useState, type RefObject } from "react";
import type { ConversationSelection } from "contracts";
import { Button } from "@/components/ui/button";
import { announceForeground } from "../../feedback/foreground-announcement";
import { useBrowserLeaveWarning } from "../../platform/use-browser-leave-warning";
import { useFrontendDrafts } from "./frontend-drafts";
import { createLocalDraftWriter, type LocalDraftStatus } from "./local-draft-writer";

export function useLocalDraft(
  selection: ConversationSelection,
  editor: RefObject<HTMLTextAreaElement | null>,
  latestRef: RefObject<string>,
  revisionRef: RefObject<number>,
) {
  const { store, error } = useFrontendDrafts();
  function load() {
    if (!store) throw new Error(error ?? "Local draft storage is unavailable.");
    return store.load(selection.sessionFile)?.draft ?? "";
  }
  const [initial] = useState(() => {
    try {
      return { text: load(), error: undefined };
    } catch (failure) {
      return {
        text: "",
        error: failure instanceof Error ? failure.message : String(failure),
      };
    }
  });
  const [text, setText] = useState(initial.text);
  const [status, setStatus] = useState<LocalDraftStatus>(
    initial.error ? { status: "failed", message: initial.error } : { status: "saved" },
  );
  const [loadFailed, setLoadFailed] = useState(Boolean(initial.error));
  const [service] = useState(() => {
    let currentSelection = selection;
    const writer = createLocalDraftWriter(
      initial.text,
      (draft) => {
        if (!store) throw new Error(error ?? "Local draft storage is unavailable.");
        store.save({ ...currentSelection, draft });
      },
      setStatus,
      Boolean(initial.error),
    );
    return {
      writer,
      setSelection(next: ConversationSelection) {
        currentSelection = next;
      },
    };
  });
  const { writer } = service;
  useLayoutEffect(() => {
    service.setSelection(selection);
  }, [selection, service]);
  useLayoutEffect(() => {
    latestRef.current = initial.text;
  }, [initial.text, latestRef]);
  useBrowserLeaveWarning(status.status !== "saved");

  function retry() {
    if (!loadFailed) {
      if (writer.retry()) {
        // The Retry button goes away with the failure.
        editor.current?.focus();
        announceForeground("Draft saved.");
      }
      return;
    }
    try {
      const restored = load();
      latestRef.current = restored;
      revisionRef.current++;
      setText(restored);
      writer.setBlocked(false);
      setLoadFailed(false);
      setStatus({ status: "saved" });
      editor.current?.focus();
      announceForeground(restored ? "Saved draft loaded." : "No saved draft found.");
    } catch (failure) {
      setStatus({
        status: "failed",
        message: failure instanceof Error ? failure.message : String(failure),
      });
    }
  }

  return {
    text,
    setText,
    writer,
    discardSaved() {
      writer.forgetSaved();
      latestRef.current = "";
      revisionRef.current++;
      setText("");
    },
    status,
    reconciling: loadFailed,
    recovery:
      status.status === "failed" ? (
        <div>
          <p>Draft not saved or loaded: {status.message}</p>
          {store ? (
            <Button type="button" onClick={retry}>
              Retry local draft storage
            </Button>
          ) : (
            <p>Make local storage available, then reload this frontend.</p>
          )}
        </div>
      ) : null,
  };
}
