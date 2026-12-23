import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConversationState, SessionHistory } from "contracts";
import {
  cancelHistorySummary,
  loadSessionHistory,
  navigateSessionHistory,
  setHistoryLabel,
  stopConversationForHistory,
} from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { isQuitDraftPaused } from "../../platform/quit-draft";
import { captureRequestOwner } from "../../platform/http";
import { useDeferredErrorToast } from "../../feedback/use-deferred-error-toast";
import { useSessionReferences } from "../session-references";

type Session = ConversationState["session"];
type Entry = SessionHistory["entries"][number];
type Draft = { text: string; revision: number; attachments?: string[] };
type Options = {
  session: Session;
  active: boolean;
  editable: boolean;
  connected: boolean;
  switching: boolean;
  isSwitchPaused: () => boolean;
  readDraft: () => Draft;
  replaceDraft: (text: string) => void;
  messageBox: () => HTMLElement | null;
  waitForReceipt: (sessionId: string, id: string) => Promise<void>;
};

function sameEntry(first: Entry, second: Entry | undefined) {
  return (
    second?.id === first.id &&
    second.parentId === first.parentId &&
    second.label === first.label &&
    second.restoresText === first.restoresText
  );
}

export function useSessionHistory(options: Options) {
  const { report: reportError } = useDeferredErrorToast();
  const references = useSessionReferences();
  const reportSessionError = useCallback(
    (id: string, label: () => string, message: string, active: boolean, prefix = false) => {
      const contextual = () =>
        prefix ? `History in session ${label()}: ${message}` : `${message} Session: ${label()}`;
      reportError(active ? message : contextual(), contextual, `${id}\0${message}`);
    },
    [reportError],
  );
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<SessionHistory>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [confirmingAttachments, setConfirmingAttachments] = useState<string[]>([]);
  const [summarizing, setSummarizing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const latest = useRef(options);
  const generation = useRef(0);
  const pending = useRef(false);
  const showing = useRef(false);
  const navigated = useRef(false);
  const confirmation = useRef<((accepted: boolean) => void) | undefined>(undefined);
  const mounted = useRef(true);
  const previousSession = useRef(options.session?.sessionId);
  const summarySession = useRef<{ sessionId: string } | undefined>(undefined);

  useLayoutEffect(() => {
    latest.current = options;
  });

  const releaseConfirmation = useCallback((accepted: boolean) => {
    confirmation.current?.(accepted);
    confirmation.current = undefined;
  }, []);

  const cancelConfirmation = useCallback(() => {
    releaseConfirmation(false);
    setConfirming(false);
  }, [releaseConfirmation]);

  const close = useCallback(() => {
    generation.current++;
    showing.current = false;
    cancelConfirmation();
    setOpen(false);
    setHistory(undefined);
    setError("");
  }, [cancelConfirmation]);

  useEffect(() => {
    mounted.current = true;
    const requestGeneration = generation;
    return () => {
      mounted.current = false;
      requestGeneration.current++;
      releaseConfirmation(false);
    };
  }, [releaseConfirmation]);

  useLayoutEffect(() => {
    const changed = previousSession.current !== options.session?.sessionId;
    previousSession.current = options.session?.sessionId;
    if (!options.active || options.switching || changed) close();
  }, [close, options.active, options.switching, options.session?.sessionId]);

  function selected(sessionId: string) {
    const current = latest.current;
    if (
      !mounted.current ||
      !current.active ||
      !current.editable ||
      !current.connected ||
      current.switching ||
      current.isSwitchPaused() ||
      isQuitDraftPaused() ||
      current.session?.sessionId !== sessionId ||
      current.session.status !== "ready"
    )
      throw new Error("The session changed or history is unavailable.");
    return current.session;
  }

  const show = useCallback(() => {
    const sessionId = latest.current.session?.sessionId;
    if (!sessionId) {
      reportError("History is unavailable.");
      return false;
    }
    const label = references.capture(sessionId);
    try {
      selected(sessionId);
      if (pending.current) throw new Error("Wait for history navigation to finish.");
      if (showing.current) return false;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "History is unavailable.";
      reportSessionError(sessionId, label, message, true, true);
      return false;
    }
    const request = ++generation.current;
    showing.current = true;
    navigated.current = false;
    setOpen(true);
    setLoading(true);
    setHistory(undefined);
    setError("");
    void loadSessionHistory(sessionId)
      .then((result) => {
        selected(sessionId);
        if (result.sessionId !== sessionId) throw new Error("History belongs to another session.");
        if (request === generation.current) setHistory(result);
      })
      .catch((failure: unknown) => {
        if (mounted.current && request === generation.current) {
          const message = failure instanceof Error ? failure.message : "Cannot load history.";
          setError(message);
          reportSessionError(sessionId, label, message, true, true);
        }
      })
      .finally(() => {
        if (mounted.current && request === generation.current) setLoading(false);
      });
    return true;
  }, [references, reportError, reportSessionError]);

  function retry() {
    if (!showing.current || loading || history || !error) return;
    close();
    show();
  }

  async function askToReplace(attachments: string[], shortcut: boolean) {
    if (shortcut) {
      showing.current = true;
      navigated.current = false;
      setOpen(true);
    }
    setConfirmingAttachments(attachments);
    setConfirming(true);
    try {
      return await new Promise<boolean>((resolve) => {
        confirmation.current = resolve;
      });
    } finally {
      if (shortcut) {
        showing.current = false;
        if (mounted.current) setOpen(false);
      }
    }
  }

  function answer(accepted: boolean) {
    releaseConfirmation(accepted);
    setConfirming(false);
  }

  function finish() {
    navigated.current = true;
    close();
  }

  async function navigate(
    entry: Entry,
    initial: SessionHistory,
    request: number,
    shortcut: boolean,
    summary?: { summarize: boolean; customInstructions: string },
  ) {
    setError("");
    const ownerIsCurrent = captureRequestOwner();
    const label = references.capture(initial.sessionId);
    let stopped = false;
    let attemptedStop = false;
    try {
      function check() {
        if (!ownerIsCurrent()) throw new Error("The backend connection changed.");
        if (request !== generation.current)
          throw new Error("The history selection is no longer active.");
        return selected(initial.sessionId);
      }
      function verify(loaded: SessionHistory) {
        if (
          loaded.sessionId !== initial.sessionId ||
          (!stopped && loaded.leafId !== initial.leafId) ||
          (shortcut && loaded.latestUserMessageId !== entry.id) ||
          !sameEntry(
            entry,
            loaded.entries.find((item) => item.id === entry.id),
          )
        )
          throw new Error(
            shortcut
              ? "History changed. Try again."
              : "History changed. Close and reopen the history tree.",
          );
      }
      check();
      // The shortcut has just loaded history; the dialog's copy may be old.
      let currentHistory = shortcut ? initial : await loadSessionHistory(initial.sessionId);
      check();
      verify(currentHistory);
      if (entry.id === currentHistory.leafId) {
        announceForeground("This is the current history position.");
        finish();
        return;
      }

      let confirmedRevision: number | undefined;
      async function confirmDraft() {
        while (entry.restoresText) {
          const draft = latest.current.readDraft();
          if ((!draft.text && !draft.attachments?.length) || draft.revision === confirmedRevision)
            return true;
          if (!(await askToReplace(draft.attachments ?? [], shortcut))) return false;
          check();
          confirmedRevision = draft.revision;
        }
        return true;
      }

      if (!(await confirmDraft())) return;
      const session = check();
      if (session.activity && session.activity !== "idle" && session.activity !== "streaming")
        throw new Error("Wait for the conversation to finish before navigating history.");
      let recalled = false;
      if (session.activity === "streaming" || (!session.activity && !session.idle)) {
        attemptedStop = true;
        const stop = await stopConversationForHistory({
          sessionId: initial.sessionId,
          targetId: entry.id,
          expectedLeafId: currentHistory.leafId,
        });
        stopped = stop.stopped;
        if (!stop.stopped) attemptedStop = false;
        check();
        if (stop.stopped && stop.recallId) {
          recalled = true;
          await latest.current.waitForReceipt(initial.sessionId, stop.recallId);
          check();
        }
      } else if (!session.idle) {
        throw new Error("Wait for the conversation to finish before navigating history.");
      }
      if (stopped) {
        currentHistory = await loadSessionHistory(initial.sessionId);
        check();
        verify(currentHistory);
        if (!shortcut) setHistory(currentHistory);
      }
      if (!recalled && !(await confirmDraft())) {
        if (stopped) {
          const message = "History navigation canceled. Work was stopped; draft kept.";
          if (request === generation.current) announceForeground(message);
          else toastForeground(`${message} Session: ${label()}`, "info");
        }
        return;
      }
      check();
      const draft = latest.current.readDraft();
      if (summary?.summarize) {
        summarySession.current = { sessionId: initial.sessionId };
        setSummarizing(true);
      }
      let result: Awaited<ReturnType<typeof navigateSessionHistory>>;
      try {
        result = await navigateSessionHistory({
          sessionId: initial.sessionId,
          targetId: entry.id,
          expectedLeafId: currentHistory.leafId,
          ...(summary?.summarize
            ? { summarize: true, customInstructions: summary.customInstructions }
            : {}),
        });
      } finally {
        summarySession.current = undefined;
        if (mounted.current) setSummarizing(false);
      }
      if (result.sessionId !== initial.sessionId)
        throw new Error("History navigation returned a different session.");
      const sameSession =
        mounted.current &&
        request === generation.current &&
        ownerIsCurrent() &&
        latest.current.active &&
        latest.current.connected &&
        latest.current.editable &&
        !latest.current.switching &&
        latest.current.session?.sessionId === initial.sessionId;
      let message =
        result.status === "aborted"
          ? "History summarization was canceled."
          : result.status === "cancelled"
            ? "History navigation was canceled by an extension."
            : result.status === "current"
              ? "This is the current history position."
              : "History position changed.";
      if (result.status === "navigated" && result.editorText !== undefined) {
        if (!recalled && sameSession && latest.current.readDraft().revision === draft.revision) {
          latest.current.replaceDraft(result.editorText);
          message += " Historical text was restored; attachments may need to be added again.";
        } else {
          message += " The newer or recalled draft was kept instead of historical text.";
        }
      }
      if (!sameSession) {
        toastForeground(`${message} Session: ${label()}`, "info");
        return;
      }
      announceForeground(message);
      if (result.status === "navigated" || result.status === "current") finish();
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : "Cannot navigate history.";
      const message = attemptedStop
        ? `${detail} ${stopped ? "Work was stopped" : "Work may have stopped"}; check the queue and draft.`
        : detail;
      if (mounted.current && request === generation.current) {
        if (!shortcut) setError(message);
        reportSessionError(initial.sessionId, label, message, true);
      } else reportSessionError(initial.sessionId, label, message, false);
    }
  }

  async function select(
    entry: Entry,
    summary?: { summarize: boolean; customInstructions: string },
  ) {
    if (!history || pending.current) return;
    pending.current = true;
    setBusy(true);
    announceForeground("Navigating history.");
    try {
      await navigate(entry, history, generation.current, false, summary);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function cancelSummary() {
    const summary = summarySession.current;
    if (!summary || cancelling) return;
    const { sessionId } = summary;
    const label = references.capture(sessionId);
    const request = generation.current;
    setCancelling(true);
    try {
      await cancelHistorySummary(sessionId);
      if (summarySession.current === summary) {
        const message = "History summary cancellation requested.";
        if (mounted.current && request === generation.current) announceForeground(message);
        else toastForeground(`${message} Session: ${label()}`, "info");
      }
    } catch (failure) {
      if (summarySession.current === summary) {
        const message =
          failure instanceof Error ? failure.message : "Cannot cancel history summarization.";
        if (mounted.current && request === generation.current) {
          setError(message);
          reportSessionError(sessionId, label, message, true);
        } else reportSessionError(sessionId, label, message, false);
      }
    } finally {
      if (mounted.current) setCancelling(false);
    }
  }

  async function setLabel(entry: Entry, label: string) {
    if (!history || pending.current) return false;
    const request = generation.current;
    const sessionId = history.sessionId;
    const sessionLabel = references.capture(sessionId);
    pending.current = true;
    setBusy(true);
    setError("");
    announceForeground("Saving history label.");
    try {
      selected(sessionId);
      const updated = await setHistoryLabel({
        sessionId,
        targetId: entry.id,
        expectedLeafId: history.leafId,
        label: label.trim() || null,
      });
      if (!mounted.current || request !== generation.current) {
        toastForeground(`History label saved. Session: ${sessionLabel()}`, "info");
        return false;
      }
      selected(sessionId);
      setHistory(updated);
      announceForeground(label.trim() ? "History label saved." : "History label removed.");
      return true;
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : "Cannot save history label.";
      const message = `${detail} The label may have been saved; reopen history to check.`;
      if (mounted.current && request === generation.current) {
        setError(message);
        reportSessionError(sessionId, sessionLabel, message, true);
      } else reportSessionError(sessionId, sessionLabel, message, false);
      return false;
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  async function editLatest() {
    const sessionId = latest.current.session?.sessionId;
    if (!sessionId) {
      reportError("History is unavailable.");
      return;
    }
    const label = references.capture(sessionId);
    try {
      selected(sessionId);
      if (pending.current || showing.current)
        throw new Error("Wait for history navigation to finish.");
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "History is unavailable.";
      reportSessionError(sessionId, label, message, true, true);
      return;
    }
    const request = ++generation.current;
    pending.current = true;
    setBusy(true);
    try {
      const initial = await loadSessionHistory(sessionId);
      selected(sessionId);
      if (request !== generation.current)
        throw new Error("The history selection is no longer active.");
      if (initial.sessionId !== sessionId) throw new Error("History belongs to another session.");
      if (initial.latestUserMessageId === null) {
        announceForeground("There is no user message to edit.");
        return;
      }
      const entry = initial.entries.find((item) => item.id === initial.latestUserMessageId);
      if (!entry) throw new Error("The history entry no longer exists.");
      await navigate(entry, initial, request, true);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Cannot load history.";
      if (mounted.current && request === generation.current)
        reportSessionError(sessionId, label, message, true);
      else reportSessionError(sessionId, label, message, false);
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  return {
    open,
    history,
    loading,
    busy,
    error,
    confirming,
    confirmingAttachments,
    summarizing,
    cancelling,
    show,
    retry,
    close,
    isBusy: () => pending.current,
    // After a successful choice, closing the dialog leads to the message box.
    finalFocus: () => (navigated.current ? latest.current.messageBox() : true),
    select,
    editLatest,
    answer,
    cancelSummary,
    setLabel,
  };
}
