import { useEffect, type RefObject } from "react";
import type { ComposerEditLatestKey } from "contracts";
import { modalOpen } from "../../sessions/session-shortcuts";

export function useDraftShortcuts({
  active,
  editor,
  recall,
  showHistory,
  editLatestKey = "alt-up",
  editLatest,
  composingCompletion,
  acceptCompletion,
  pickAttachments,
  send,
}: {
  active: boolean;
  editor: RefObject<HTMLTextAreaElement | null>;
  recall: () => Promise<void>;
  showHistory: () => boolean;
  editLatestKey?: ComposerEditLatestKey;
  editLatest: () => void;
  composingCompletion: () => boolean;
  acceptCompletion: () => boolean;
  pickAttachments: () => void;
  send: (mode: "followUp") => Promise<void>;
}) {
  useEffect(() => {
    if (!active) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() !== "q" ||
        !event.altKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        modalOpen()
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target !== editor.current &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      )
        return;
      event.preventDefault();
      void recall();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, editor, recall]);

  useEffect(() => {
    if (!active) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key !== "ArrowUp" ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        modalOpen()
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target !== editor.current &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      )
        return;
      event.preventDefault();
      showHistory();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, editor, showHistory]);

  useEffect(() => {
    if (!active) return;
    function onKeyDown(event: KeyboardEvent) {
      const ctrlUp = editLatestKey === "ctrl-up";
      if (
        event.key !== "ArrowUp" ||
        event.ctrlKey !== ctrlUp ||
        event.altKey === ctrlUp ||
        event.shiftKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        event.target !== editor.current ||
        composingCompletion() ||
        modalOpen()
      )
        return;
      // Control+Up also moves by paragraph, so it only recalls from an empty editor.
      if (ctrlUp && editor.current?.value) return;
      event.preventDefault();
      editLatest();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, editor, editLatestKey, editLatest, composingCompletion]);

  useEffect(() => {
    if (!active) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() !== "u" ||
        !event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        modalOpen()
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target !== editor.current &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      )
        return;
      event.preventDefault();
      pickAttachments();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, editor, pickAttachments]);

  useEffect(() => {
    if (!active) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() !== "q" ||
        !event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.metaKey ||
        event.repeat ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        modalOpen()
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target !== editor.current &&
        (target.matches("input, textarea, select") || target.isContentEditable)
      )
        return;
      if (target === editor.current && composingCompletion()) return;
      event.preventDefault();
      if (target === editor.current && acceptCompletion()) {
        event.stopPropagation();
        return;
      }
      void send("followUp");
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [active, editor, acceptCompletion, composingCompletion, send]);
}
