import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sessionPrefix, type EditorAction } from "contracts";
import { acknowledgeEditorAction, claimEditorAction } from "./extension-editor-api";
import { useDeferredErrorToast } from "../feedback/use-deferred-error-toast";
import { captureRequestOwner } from "../platform/http";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { useSessionReferences } from "../sessions/session-references";

type OwnedAction = {
  applied: boolean;
  ownerIsCurrent: () => boolean;
  reviewed: boolean;
  error?: string;
};
const uncertainMessage =
  "An extension editor update may already have been applied in another draft. Review it before resolving.";

export function useExtensionEditorActions({
  sessionId,
  actions,
  active,
  connected,
  paused,
  canApply,
  apply,
  flush,
  retrySave,
}: {
  sessionId?: string;
  actions?: EditorAction[];
  active: boolean;
  connected: boolean;
  paused: boolean;
  canApply: () => boolean;
  apply: (action: EditorAction) => void;
  flush: () => Promise<void>;
  retrySave: () => void;
}) {
  const references = useSessionReferences();
  const [issue, setIssue] = useState<{ id: string; message: string }>();
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState<string>();
  const [claimNeeded, setClaimNeeded] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const owned = useRef(new Map<string, OwnedAction>());
  const finished = useRef(new Set<string>());
  const running = useRef(false);
  const manualClaim = useRef<string>(undefined);
  const mounted = useRef(false);
  const current = useRef({ active, canApply, apply, flush, retrySave });
  const availability = useRef({ sessionId, connected, paused, actionId: actions?.[0]?.id });
  const { report: reportError, clear: clearPendingToast } = useDeferredErrorToast();
  const reportSessionError = useCallback(
    (id: string, label: () => string, message: string) => {
      const contextual = () => `${sessionPrefix(label())}${message}`;
      reportError(current.current.active ? message : contextual(), contextual, `${id}\0${message}`);
    },
    [reportError],
  );
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    current.current = { active, canApply, apply, flush, retrySave };
    availability.current = { sessionId, connected, paused, actionId: actions?.[0]?.id };
  }, [active, canApply, apply, flush, retrySave, sessionId, connected, paused, actions]);
  const action = actions?.[0];

  useEffect(() => {
    if (
      !sessionId ||
      !action ||
      !connected ||
      paused ||
      issue?.id === action.id ||
      running.current ||
      (claimNeeded === action.id && manualClaim.current !== action.id)
    )
      return;
    if (finished.current.has(action.id)) return;
    running.current = true;
    const label = references.capture(sessionId);
    void (async () => {
      let flushing = false;
      let waiting = false;
      const ownerIsCurrent = captureRequestOwner();
      const assertAvailable = () => {
        const latest = availability.current;
        if (
          !mounted.current ||
          !ownerIsCurrent() ||
          !latest.connected ||
          latest.paused ||
          latest.sessionId !== sessionId ||
          latest.actionId !== action.id
        )
          throw new Error("The frontend connection changed.");
      };
      try {
        let state = owned.current.get(action.id);
        if (state && !state.ownerIsCurrent()) {
          setUncertain(action.id);
          setIssue({
            id: action.id,
            message: uncertainMessage,
          });
          reportSessionError(sessionId, label, uncertainMessage);
          return;
        }
        if (!state) {
          const review = manualClaim.current === action.id;
          const result = await claimEditorAction(sessionId, action.id, review);
          assertAvailable();
          if (result === "review" || result === "other") {
            manualClaim.current = undefined;
            setClaimNeeded(action.id);
            if (result === "review") {
              const message = "An extension editor update requires your review before applying it.";
              if (current.current.active) announceForeground(message);
              else toastForeground(`${sessionPrefix(label())}${message}`, "info");
            }
            if (review && result === "other") {
              const message = "Another frontend is handling this editor update.";
              setIssue({
                id: action.id,
                message,
              });
              if (current.current.active && availability.current.sessionId === sessionId)
                announceForeground(message);
              else toastForeground(`${sessionPrefix(label())}${message}`, "info");
            }
            return;
          }
          if (result === "uncertain") {
            setUncertain(action.id);
            const message = uncertainMessage;
            setIssue({ id: action.id, message });
            reportSessionError(sessionId, label, message);
            return;
          }
          manualClaim.current = undefined;
          setClaimNeeded(undefined);
          state = { applied: false, ownerIsCurrent, reviewed: review };
          owned.current.set(action.id, state);
        }
        if (!current.current.canApply()) {
          waiting = true;
          return;
        }
        if (!state.applied) {
          try {
            current.current.apply(action);
          } catch (error) {
            state.error = error instanceof Error ? error.message : "Cannot update the draft.";
          }
          state.applied = true;
        }
        if (!state.error) {
          flushing = true;
          await current.current.flush();
          flushing = false;
        }
        assertAvailable();
        await acknowledgeEditorAction({
          sessionId,
          id: action.id,
          ...(state.error ? { error: state.error } : {}),
        });
        finished.current.add(action.id);
        if (mounted.current) setNotice(state.error ?? "");
        if (state.error && mounted.current) {
          reportSessionError(sessionId, label, state.error);
        } else if (mounted.current) {
          const message = "Extension editor update applied.";
          if (current.current.active && availability.current.sessionId === sessionId)
            announceForeground(message);
          else if (state.reviewed) toastForeground(`${sessionPrefix(label())}${message}`, "info");
        }
        owned.current.delete(action.id);
      } catch (error) {
        if (mounted.current && availability.current.actionId === action.id) {
          const detail = error instanceof Error ? error.message : "Cannot update the draft.";
          const message = `${detail} Check the draft before retrying.`;
          setIssue({ id: action.id, message });
          if (!flushing) {
            const contextual = () =>
              `Extension editor update failed in session ${label()}: ${detail} Reopen the session to retry.`;
            reportError(
              current.current.active ? message : contextual(),
              contextual,
              `${sessionId}\0${message}`,
            );
          }
        }
      } finally {
        running.current = false;
        if (mounted.current && !waiting) setAttempt((value) => value + 1);
      }
    })();
  }, [
    sessionId,
    action,
    connected,
    paused,
    issue,
    claimNeeded,
    attempt,
    reportError,
    reportSessionError,
    references,
    canApply,
  ]);

  const retry = useCallback(() => {
    clearPendingToast();
    if (action && owned.current.get(action.id)?.applied) current.current.retrySave();
    setIssue(undefined);
    setAttempt((value) => value + 1);
  }, [action, clearPendingToast]);

  const dismissUncertain = useCallback(async () => {
    if (!sessionId || !action || running.current) return;
    running.current = true;
    const label = references.capture(sessionId);
    const ownerIsCurrent = captureRequestOwner();
    try {
      const status = await claimEditorAction(sessionId, action.id, true);
      if (status !== "uncertain")
        throw new Error("Another frontend is handling this editor update.");
      if (
        !ownerIsCurrent() ||
        !availability.current.connected ||
        availability.current.paused ||
        availability.current.sessionId !== sessionId ||
        availability.current.actionId !== action.id
      )
        throw new Error("The frontend connection changed.");
      await acknowledgeEditorAction({
        sessionId,
        id: action.id,
        error: "Extension editor update could not be confirmed; the user reviewed the update.",
      });
      finished.current.add(action.id);
      owned.current.delete(action.id);
      if (mounted.current) {
        clearPendingToast();
        setIssue(undefined);
        setUncertain(undefined);
        const message = "Extension editor update dismissed.";
        if (current.current.active && availability.current.sessionId === sessionId)
          announceForeground(message);
        else toastForeground(`${sessionPrefix(label())}${message}`, "info");
      }
    } catch (error) {
      if (mounted.current && availability.current.actionId === action.id) {
        const message =
          error instanceof Error ? error.message : "Cannot resolve the editor update.";
        setIssue({ id: action.id, message });
        reportSessionError(sessionId, label, message);
      }
    } finally {
      running.current = false;
    }
  }, [action, sessionId, references, reportSessionError, clearPendingToast]);

  return {
    issue: action && issue?.id === action.id ? issue.message : "",
    notice,
    retry,
    dismissUncertain,
    uncertain: Boolean(action && uncertain === action.id),
    uncertainAction: action && uncertain === action.id ? action : undefined,
    claimNeeded: Boolean(action && claimNeeded === action.id),
    claimAction: action && claimNeeded === action.id ? action : undefined,
    canClaim: connected && !paused,
    claim: () => {
      if (!action) return;
      manualClaim.current = action.id;
      setIssue(undefined);
      setClaimNeeded(undefined);
      setAttempt((value) => value + 1);
    },
  };
}
