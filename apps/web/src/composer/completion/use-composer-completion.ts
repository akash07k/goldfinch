import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { DraftWriter } from "../draft/local-draft-writer";
import {
  applyCompletion,
  completionAt,
  type CompletionContext,
  type PathTrigger,
} from "./composer-completion";
import { loadCompletion, rankCommands, type CompletionItem } from "./composer-completion-source";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";

type Snapshot = {
  scope: { sessionId: string | undefined; enabled: boolean };
  text: string;
  context: CompletionContext;
  items: CompletionItem[];
  catalog?: CompletionItem[];
  pending?: "arguments" | "transition";
  announcement?: { index: number; message: string };
};

export function useDraftCompletion({
  editor,
  latestRef,
  revisionRef,
  text,
  setText,
  writer,
  sessionId,
  enabled,
}: {
  editor: RefObject<HTMLTextAreaElement | null>;
  latestRef: RefObject<string>;
  revisionRef: RefObject<number>;
  text: string;
  setText: (text: string) => void;
  writer: DraftWriter;
  sessionId?: string;
  enabled: boolean;
}) {
  const pendingCaret = useRef<{ text: string; caret: number }>(undefined);
  const replace = useCallback(
    (draft: string, caret: number) => {
      if (draft === latestRef.current) {
        editor.current?.setSelectionRange(caret, caret);
        return;
      }
      latestRef.current = draft;
      revisionRef.current++;
      pendingCaret.current = { text: draft, caret };
      setText(draft);
      writer.update(draft);
    },
    [editor, latestRef, revisionRef, setText, writer],
  );
  const completion = useComposerCompletion({ editor, sessionId, enabled, replace });
  useLayoutEffect(() => {
    const pending = pendingCaret.current;
    if (pending && editor.current?.value === pending.text) {
      editor.current.focus();
      editor.current.setSelectionRange(pending.caret, pending.caret);
      pendingCaret.current = undefined;
    }
  }, [editor, text]);
  return completion;
}

export function useComposerCompletion({
  editor,
  sessionId,
  enabled,
  replace,
}: {
  editor: RefObject<HTMLTextAreaElement | null>;
  sessionId: string | undefined;
  enabled: boolean;
  replace: (text: string, caret: number) => void;
}) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState<{ scope: Snapshot["scope"]; message: string }>();
  const [warning, setWarning] = useState<{ scope: Snapshot["scope"]; message: string }>();
  const lastWarning = useRef("");
  const [highlightedIndex, setHighlightedIndex] = useState<number>();
  const current = useRef<Snapshot>(undefined);
  // The text of the last suggestions shown, kept while the next lookup is loading.
  const shownFor = useRef<string>(undefined);
  const highlighted = useRef<number | undefined>(undefined);
  const serial = useRef(0);
  const loadingPath = useRef<number>(undefined);
  const queued = useRef<{ sequence: number; value: string; label: string }>(undefined);
  const composing = useRef(false);
  const pathTrigger = useRef<PathTrigger & { scope: Snapshot["scope"] }>(undefined);
  const last = useRef<{ scope: Snapshot["scope"]; text: string; start: number; end: number }>(
    undefined,
  );
  const scopeKey = useMemo(() => ({ sessionId, enabled }), [sessionId, enabled]);
  const scope = useRef(scopeKey);

  useEffect(() => {
    if (
      !snapshot ||
      snapshot.scope !== scopeKey ||
      snapshot.pending ||
      !snapshot.announcement ||
      current.current !== snapshot ||
      highlighted.current !== snapshot.announcement.index ||
      document.activeElement !== editor.current ||
      editor.current?.value !== snapshot.text ||
      editor.current.selectionStart !== snapshot.context.end ||
      editor.current.selectionEnd !== snapshot.context.end
    )
      return;
    announceForeground(snapshot.announcement.message);
  }, [editor, scopeKey, snapshot]);

  useEffect(() => {
    if (!warning || warning.scope !== scopeKey) return;
    const deliver = () => {
      if (warning.message !== lastWarning.current && toastForeground(warning.message, "warning"))
        lastWarning.current = warning.message;
    };
    window.addEventListener("focus", deliver);
    document.addEventListener("visibilitychange", deliver);
    return () => {
      window.removeEventListener("focus", deliver);
      document.removeEventListener("visibilitychange", deliver);
    };
  }, [scopeKey, warning]);

  const highlight = useCallback((index: number | undefined) => {
    highlighted.current = index;
    setHighlightedIndex(index);
  }, []);

  const dismiss = useCallback(() => {
    serial.current++;
    queued.current = undefined;
    current.current = undefined;
    shownFor.current = undefined;
    highlight(undefined);
    setSnapshot(undefined);
    setError(undefined);
    setWarning(undefined);
    lastWarning.current = "";
  }, [highlight]);

  const insert = useCallback(
    (text: string, context: CompletionContext, item: CompletionItem) => {
      const result = applyCompletion(text, context, item.value, item.directory);
      dismiss();
      pathTrigger.current = result.trigger && { ...result.trigger, scope: scope.current };
      last.current = undefined;
      replace(result.text, result.caret);
    },
    [dismiss, replace],
  );

  useLayoutEffect(() => {
    scope.current = scopeKey;
    lastWarning.current = "";
    const active = current;
    const requests = serial;
    const queuedSelection = queued;
    const activeScope = scope;
    const previous = last;
    return () => {
      requests.current++;
      queuedSelection.current = undefined;
      active.current = undefined;
      activeScope.current = { sessionId: undefined, enabled: false };
      previous.current = undefined;
    };
  }, [scopeKey]);

  const refresh = useCallback(() => {
    const node = editor.current;
    if (!enabled || !sessionId || composing.current || !node || document.activeElement !== node)
      return;
    const text = node.value;
    const start = node.selectionStart;
    const end = node.selectionEnd;
    const previous = last.current;
    if (
      previous?.scope === scopeKey &&
      previous.text === text &&
      previous.start === start &&
      previous.end === end
    )
      return;
    last.current = { scope: scopeKey, text, start, end };
    queued.current = undefined;
    const sequence = ++serial.current;
    const trigger = pathTrigger.current?.scope === scopeKey ? pathTrigger.current : undefined;
    const context = completionAt(text, start, end, trigger);
    if (context?.kind !== "path" || context.start !== trigger?.before.length)
      pathTrigger.current = undefined;
    const previousSnapshot = current.current;
    const matching =
      context?.kind === "command" &&
      previousSnapshot?.scope === scopeKey &&
      previousSnapshot.context.kind === "command" &&
      previousSnapshot.catalog
        ? rankCommands(previousSnapshot.catalog, context.prefix)
        : [];
    const retained =
      context && matching.length
        ? { scope: scopeKey, text, context, items: matching, catalog: previousSnapshot?.catalog }
        : undefined;
    const pending =
      context?.kind === "arguments" &&
      previousSnapshot?.scope === scopeKey &&
      ((previousSnapshot.context.kind === "arguments" &&
        previousSnapshot.context.command === context.command &&
        previousSnapshot.context.start === context.start) ||
        (previousSnapshot.context.kind === "command" &&
          previousSnapshot.context.prefix === context.command &&
          previousSnapshot.text.slice(0, previousSnapshot.context.end) ===
            text.slice(0, context.start - 1)))
        ? {
            ...previousSnapshot,
            pending:
              previousSnapshot.context.kind === "arguments"
                ? ("arguments" as const)
                : ("transition" as const),
          }
        : undefined;
    const listWasOpen = shownFor.current !== undefined && shownFor.current !== text;
    if (!context) shownFor.current = undefined;
    current.current = retained ?? pending;
    if (!retained && !pending) highlight(undefined);
    else if (retained && previousSnapshot?.text !== text) highlight(0);
    setError(undefined);
    setWarning(undefined);
    setSnapshot(
      (previous) =>
        retained ??
        pending ??
        (context && previous?.scope === scopeKey
          ? { scope: scopeKey, text, context, items: [] }
          : undefined),
    );
    if (!context) {
      lastWarning.current = "";
      return;
    }
    const stillCurrent = () => {
      const valid =
        serial.current === sequence &&
        scope.current.enabled &&
        scope.current.sessionId === sessionId &&
        editor.current === node &&
        document.activeElement === node &&
        node.value === text &&
        node.selectionStart === start &&
        node.selectionEnd === end;
      if (!valid && serial.current === sequence) {
        queued.current = undefined;
        current.current = undefined;
        highlight(undefined);
        setSnapshot(undefined);
      }
      return valid;
    };
    if (context.kind === "path") loadingPath.current = sequence;
    void loadCompletion(sessionId, context).then(
      ({ items, catalog, warnings }) => {
        if (loadingPath.current === sequence) loadingPath.current = undefined;
        if (!stillCurrent()) return;
        const selection = queued.current?.sequence === sequence ? queued.current : undefined;
        queued.current = undefined;
        if (warnings?.length) {
          const message = `Some path suggestions could not be inspected: ${warnings.join(" ")}`;
          setWarning({ scope: scopeKey, message });
          if (message !== lastWarning.current && toastForeground(message, "warning"))
            lastWarning.current = message;
        } else {
          lastWarning.current = "";
        }
        if (selection) {
          const item = items.find(
            (candidate) =>
              candidate.value === selection.value && candidate.label === selection.label,
          );
          if (item) {
            insert(text, context, item);
            return;
          }
          announceForeground("That suggestion is no longer available.");
        }
        if (!items.length) {
          current.current = undefined;
          shownFor.current = undefined;
          highlight(undefined);
          setSnapshot(undefined);
          if ((pending || listWasOpen) && !selection) announceForeground("No suggestions.");
          return;
        }
        const next: Snapshot = { scope: scopeKey, text, context, items, catalog };
        if (pending?.pending === "arguments") {
          const previousIndex = highlighted.current ?? 0;
          const previousItem = pending.items[previousIndex];
          const sameItem = (item: CompletionItem) =>
            item.value === previousItem?.value && item.label === previousItem?.label;
          const occurrence = pending.items.slice(0, previousIndex).filter(sameItem).length;
          let found = 0;
          const index = items.findIndex((item) => sameItem(item) && found++ === occurrence);
          const nextIndex = index < 0 ? 0 : index;
          if (highlighted.current !== nextIndex) highlight(nextIndex);
          const changed =
            pending.items.length !== items.length ||
            items.some((item, itemIndex) => {
              const previous = pending.items[itemIndex];
              return (
                item.value !== previous?.value ||
                item.label !== previous?.label ||
                item.description !== previous?.description ||
                item.accessibleLabel !== previous?.accessibleLabel
              );
            });
          if (index >= 0 && changed) {
            const item = items[index]!;
            const label =
              item.accessibleLabel ??
              `${item.label}${item.description ? ` — ${item.description}` : ""}`;
            next.announcement = { index, message: `${label} ${index + 1} of ${items.length}` };
          }
        }
        current.current = next;
        shownFor.current = text;
        if (!retained && (!pending || pending.pending === "transition")) highlight(0);
        setSnapshot(next);
      },
      (failure: unknown) => {
        if (loadingPath.current === sequence) loadingPath.current = undefined;
        if (stillCurrent()) {
          queued.current = undefined;
          const message = failure instanceof Error ? failure.message : "Cannot load suggestions.";
          current.current = undefined;
          shownFor.current = undefined;
          highlight(undefined);
          setSnapshot(undefined);
          lastWarning.current = "";
          setError({ scope: scopeKey, message });
          toastForeground(`Cannot load suggestions: ${message}`, "error");
        }
      },
    );
  }, [editor, enabled, highlight, insert, scopeKey, sessionId]);

  const accept = useCallback(
    (index = highlighted.current) => {
      const state = current.current;
      const node = editor.current;
      if (!node || composing.current || !scope.current.enabled || document.activeElement !== node)
        return false;
      if (!state) {
        // Enter or Tab must not send or leave the composer with an unfinished path.
        if (loadingPath.current !== serial.current) return false;
        announceForeground("Waiting for suggestions.");
        return true;
      }
      if (scope.current !== state.scope) return false;
      if (state.pending) {
        if (state.pending === "transition") {
          announceForeground("Waiting for suggestions.");
          return true;
        }
        const item = index === undefined ? undefined : state.items[index];
        if (item)
          queued.current = { sequence: serial.current, value: item.value, label: item.label };
        announceForeground("Waiting for updated suggestions.");
        return true;
      }
      if (
        index === undefined ||
        node.value !== state.text ||
        node.selectionStart !== state.context.end ||
        node.selectionEnd !== state.context.end
      )
        return false;
      const item = state.items[index];
      if (!item) return false;
      insert(state.text, state.context, item);
      return true;
    },
    [editor, insert],
  );
  const isComposing = useCallback(() => composing.current, []);
  const cancelQueuedSelection = useCallback(() => {
    queued.current = undefined;
  }, []);

  return {
    items: snapshot?.scope === scopeKey ? snapshot.items : [],
    open: snapshot?.scope === scopeKey,
    pending: snapshot?.scope === scopeKey && !!snapshot.pending,
    error: error?.scope === scopeKey ? error.message : "",
    warning: warning?.scope === scopeKey ? warning.message : "",
    highlightedIndex: snapshot?.scope === scopeKey ? highlightedIndex : undefined,
    accept,
    cancelQueuedSelection,
    isComposing,
    dismiss,
    refresh,
    highlight,
    startComposition: () => {
      composing.current = true;
      dismiss();
    },
    endComposition: () => {
      composing.current = false;
      last.current = undefined;
      refresh();
    },
    blur: () => {
      last.current = undefined;
      dismiss();
    },
  };
}
