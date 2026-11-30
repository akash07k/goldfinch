import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type { EditorAction } from "contracts";
import type { DraftWriter } from "../composer/draft/local-draft-writer";
import { useExtensionEditorActions } from "./use-extension-editor-actions";

type Selection = { text: string; start: number; end: number };

export function useExtensionEditor({
  sessionId,
  actions,
  active,
  connected,
  paused,
  canApply,
  editorRef,
  latestRef,
  revisionRef,
  text,
  setText,
  writer,
}: {
  sessionId?: string;
  actions?: EditorAction[];
  active: boolean;
  connected: boolean;
  paused: boolean;
  canApply: () => boolean;
  editorRef: RefObject<HTMLTextAreaElement | null>;
  latestRef: RefObject<string>;
  revisionRef: RefObject<number>;
  text: string;
  setText: (text: string) => void;
  writer: DraftWriter;
}) {
  const selectionRef = useRef<Selection>(undefined);
  const pendingRef = useRef<Selection>(undefined);
  const rememberSelection = useCallback(() => {
    const node = editorRef.current;
    if (node && node.value === latestRef.current) {
      selectionRef.current = {
        text: node.value,
        start: node.selectionStart,
        end: node.selectionEnd,
      };
    }
  }, [editorRef, latestRef]);
  useLayoutEffect(() => {
    if (active) return rememberSelection;
  }, [active, rememberSelection]);
  useLayoutEffect(() => {
    const pending = pendingRef.current;
    const node = editorRef.current;
    if (pending && node?.value === pending.text) {
      node.setSelectionRange(pending.start, pending.end);
      pendingRef.current = undefined;
    }
  }, [editorRef, text, active]);

  const apply = useCallback(
    (action: EditorAction) => {
      if (active) rememberSelection();
      const current = latestRef.current;
      const selection = selectionRef.current;
      let start = 0;
      let end = current.length;
      if (action.method === "paste") {
        if (!selection || selection.text !== current)
          throw new Error(
            "Cannot paste extension text: the session's caret position is unavailable.",
          );
        start = selection.start;
        end = selection.end;
      }
      const updated = current.slice(0, start) + action.text + current.slice(end);
      const caret = start + action.text.length;
      const next = { text: updated, start: caret, end: caret };
      selectionRef.current = next;
      pendingRef.current = next;
      latestRef.current = updated;
      revisionRef.current++;
      setText(updated);
      writer.update(updated);
    },
    [active, latestRef, rememberSelection, revisionRef, setText, writer],
  );
  const flush = useCallback(() => writer.flush(), [writer]);
  const retrySave = useCallback(() => writer.retry(), [writer]);
  const control = useExtensionEditorActions({
    sessionId,
    actions,
    active,
    connected,
    paused,
    canApply,
    apply,
    flush,
    retrySave,
  });
  return {
    ...control,
    rememberSelection,
  };
}
