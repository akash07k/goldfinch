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
import { applyCompletion, completionAt, type CompletionContext } from "./composer-completion";
import { loadCompletion, rankCommands, type CompletionItem } from "./composer-completion-source";
import { toastForeground } from "../../feedback/foreground-toast";

type Snapshot = {
  scope: { sessionId: string | undefined; enabled: boolean };
  text: string;
  context: CompletionContext;
  items: CompletionItem[];
  catalog?: CompletionItem[];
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
  const highlighted = useRef<number | undefined>(undefined);
  const serial = useRef(0);
  const composing = useRef(false);
  const last = useRef<{ scope: Snapshot["scope"]; text: string; start: number; end: number }>(
    undefined,
  );
  const scopeKey = useMemo(() => ({ sessionId, enabled }), [sessionId, enabled]);
  const scope = useRef(scopeKey);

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
    current.current = undefined;
    highlight(undefined);
    setSnapshot(undefined);
    setError(undefined);
    setWarning(undefined);
    lastWarning.current = "";
  }, [highlight]);

  useLayoutEffect(() => {
    scope.current = scopeKey;
    lastWarning.current = "";
    const active = current;
    const requests = serial;
    const activeScope = scope;
    const previous = last;
    return () => {
      requests.current++;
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
    const sequence = ++serial.current;
    const context = completionAt(text, start, end);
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
    current.current = retained;
    if (!retained) highlight(undefined);
    else if (previousSnapshot?.text !== text) highlight(0);
    setError(undefined);
    setWarning(undefined);
    setSnapshot(
      (previous) =>
        retained ??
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
        current.current = undefined;
        highlight(undefined);
        setSnapshot(undefined);
      }
      return valid;
    };
    void loadCompletion(sessionId, context).then(
      ({ items, catalog, warnings }) => {
        if (!stillCurrent()) return;
        if (warnings?.length) {
          const message = `Some path suggestions could not be inspected: ${warnings.join(" ")}`;
          setWarning({ scope: scopeKey, message });
          if (message !== lastWarning.current && toastForeground(message, "warning"))
            lastWarning.current = message;
        } else {
          lastWarning.current = "";
        }
        if (!items.length) {
          current.current = undefined;
          highlight(undefined);
          setSnapshot(undefined);
          return;
        }
        const next = { scope: scopeKey, text, context, items, catalog };
        current.current = next;
        if (!retained) highlight(0);
        setSnapshot(next);
      },
      (failure: unknown) => {
        if (stillCurrent()) {
          const message = failure instanceof Error ? failure.message : "Cannot load suggestions.";
          current.current = undefined;
          highlight(undefined);
          setSnapshot(undefined);
          lastWarning.current = "";
          setError({ scope: scopeKey, message });
          toastForeground(`Cannot load suggestions: ${message}`, "error");
        }
      },
    );
  }, [editor, enabled, highlight, scopeKey, sessionId]);

  const accept = useCallback(
    (index = highlighted.current) => {
      const state = current.current;
      const node = editor.current;
      if (
        index === undefined ||
        !state ||
        !node ||
        composing.current ||
        !scope.current.enabled ||
        scope.current !== state.scope ||
        document.activeElement !== node ||
        node.value !== state.text ||
        node.selectionStart !== state.context.end ||
        node.selectionEnd !== state.context.end
      )
        return false;
      const item = state.items[index];
      if (!item) return false;
      const result = applyCompletion(state.text, state.context, item.value, item.directory);
      dismiss();
      last.current = undefined;
      replace(result.text, result.caret);
      return true;
    },
    [dismiss, editor, replace],
  );
  const isComposing = useCallback(() => composing.current, []);

  return {
    items: snapshot?.scope === scopeKey ? snapshot.items : [],
    open: snapshot?.scope === scopeKey,
    error: error?.scope === scopeKey ? error.message : "",
    warning: warning?.scope === scopeKey ? warning.message : "",
    highlightedIndex: snapshot?.scope === scopeKey ? highlightedIndex : undefined,
    accept,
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
