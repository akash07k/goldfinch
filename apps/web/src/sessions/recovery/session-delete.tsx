import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SessionDeletionTarget } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { DeletionDraftSaveFailure, pauseDeletionDraft } from "./deletion-draft";
import { SessionDeletionRecovery } from "./session-deletion-recovery";
import { RemoteSessionDeleteDialog } from "./remote-session-delete-dialog";
import { useSessionDeletionRecovery } from "./session-deletion-recovery-store";
import {
  canDismissDeletion,
  clearRecovery,
  dismissReservation,
  isDefiniteUnsavedRejection,
  releaseDecision,
  type Attempt,
  type Phase,
} from "./session-delete-attempt";
import { errorText as detail } from "../../error-text";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { isRemoteMode } from "../../platform/http";
import { beginDeletionDecision, recycleSession } from "../../platform/platform";
import {
  deletePreparedSession,
  discardUnsavedSession,
  prepareSessionDeletion,
  retrySessionDeletionCleanup,
  sessionDeletionStatus,
} from "../navigation/session-discovery";

export type DeletionTarget = SessionDeletionTarget & { label: string };
const pendingShutdown = "Session shutdown is pending. You can dismiss without deleting.";
type Props = {
  target: DeletionTarget | null;
  canManage: boolean;
  onClose: () => void;
  onDeleted: (target: DeletionTarget, unsaved: boolean) => void;
  finalFocus?: () => HTMLElement | null;
};

export function SessionDelete(props: Props) {
  const recovery = useSessionDeletionRecovery();
  return (
    <>
      {!props.target && (
        <SessionDeletionRecovery
          recovery={recovery}
          canManage={props.canManage && !isRemoteMode()}
          onDeleted={props.onDeleted}
          finalFocus={props.finalFocus}
        />
      )}
      <SessionDeleteDialog {...props} recovery={recovery} />
    </>
  );
}

function SessionDeleteDialog({
  target,
  canManage,
  onClose,
  onDeleted,
  finalFocus,
  recovery,
}: Props & { recovery: ReturnType<typeof useSessionDeletionRecovery> }) {
  const [method, setMethod] = useState<"recycle" | "permanent">("recycle");
  const [phase, setPhase] = useState<Phase>("acquiring");
  const [error, setError] = useState("");
  const [canRetryCleanup, setCanRetryCleanup] = useState(false);
  const [canCheckCleanup, setCanCheckCleanup] = useState(false);
  const remote = isRemoteMode();
  const clearRecoveryRecord = recovery.clear;
  const current = useRef<Attempt>(undefined);
  const title = useRef<HTMLHeadingElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const progress = useRef<HTMLParagraphElement>(null);

  function showError(message: string, alreadyReported = false) {
    setError(message);
    setPhase("error");
    if (!alreadyReported) toastForeground(message, "error");
  }

  useEffect(() => {
    if (!target || remote) return;
    const attempt: Attempt = {
      target,
      decision: beginDeletionDecision(),
      started: false,
      preparing: false,
      deleted: false,
      decisionFailed: false,
      cancelled: false,
      executing: false,
    };
    current.current = attempt;
    void attempt.decision.then(
      () => {
        if (current.current === attempt && !attempt.cancelled) setPhase("confirm");
      },
      (failure: unknown) => {
        attempt.decisionFailed = true;
        if (current.current === attempt && !attempt.cancelled) {
          showError(detail(failure));
        }
      },
    );
    return () => {
      if (current.current === attempt) current.current = undefined;
      attempt.cancelled = true;
      attempt.draft?.release();
      void (async () => {
        try {
          if (!attempt.executing) {
            const token = attempt.token;
            await dismissReservation(attempt);
            clearRecovery(attempt, clearRecoveryRecord, token);
          }
        } catch (failure) {
          toastForeground(
            `Cannot confirm session deletion was dismissed: ${detail(failure)}`,
            "error",
          );
        }
        if (!attempt.decisionFailed) {
          try {
            await releaseDecision(attempt);
          } catch (failure) {
            console.error("Cannot release the deletion decision:", failure);
          }
        }
      })();
    };
  }, [target, remote, clearRecoveryRecord]);

  useLayoutEffect(() => {
    if (target && !remote && error && phase === "error") cancel.current?.focus();
  }, [target, error, phase, remote]);

  useLayoutEffect(() => {
    if (!target || remote || !document.hasFocus()) return;
    if (phase === "checking" || phase === "shutdown") cancel.current?.focus();
    else if (
      phase === "settling" ||
      phase === "preparing" ||
      phase === "deleting" ||
      phase === "checking-cleanup" ||
      phase === "cleaning" ||
      phase === "canceling"
    )
      progress.current?.focus();
  }, [target, phase, remote]);

  useEffect(() => {
    if (!target || remote) return;
    if (phase === "acquiring") announceForeground("Preparing the deletion decision.");
    else if (phase === "checking")
      announceForeground("Checking session shutdown. You can dismiss without deleting.");
    else if (phase === "shutdown") announceForeground(pendingShutdown);
  }, [target, phase, remote]);

  function close() {
    onClose();
    setMethod("recycle");
    setError("");
    setCanRetryCleanup(false);
    setCanCheckCleanup(false);
    setPhase("acquiring");
  }

  async function release(attempt: Attempt) {
    attempt.draft?.release();
    attempt.draft = undefined;
    await releaseDecision(attempt);
  }

  async function dismiss() {
    const attempt = current.current;
    if (!attempt || attempt.cancelled || attempt.executing) return;
    attempt.cancelled = true;
    if (attempt.decisionFailed) {
      close();
      return;
    }
    setPhase("canceling");
    try {
      if (attempt.token) {
        const token = attempt.token;
        await dismissReservation(attempt);
        clearRecovery(attempt, recovery.clear, token);
        toastForeground(
          "Deletion dismissed. The session may have stopped; reopen it after shutdown finishes.",
          "info",
        );
      }
      await release(attempt);
      close();
    } catch (failure) {
      if (attempt.decisionFailed) {
        showError(detail(failure));
        return;
      }
      attempt.draft?.release();
      attempt.draft = undefined;
      try {
        await releaseDecision(attempt);
      } catch (releaseFailure) {
        showError(`${detail(failure)} Cannot confirm decision release: ${detail(releaseFailure)}`);
        return;
      }
      showError(
        `Cannot confirm dismissal: ${detail(failure)}. No deletion will be started by this dialog.`,
      );
    }
  }

  async function confirm() {
    const attempt = current.current;
    if (
      !attempt ||
      !canManage ||
      recovery.record ||
      recovery.error ||
      phase !== "confirm" ||
      attempt.cancelled ||
      attempt.started
    )
      return;
    attempt.started = true;
    setError("");
    let warning: string | undefined;
    try {
      const decisionId = await attempt.decision;
      if (attempt.cancelled) return;
      attempt.draft = pauseDeletionDraft(attempt.target.sessionFile);
      setPhase("settling");
      await attempt.draft?.settle();
      if (attempt.cancelled) return;
      setPhase("preparing");
      attempt.preparing = true;
      const { label: _label, ...identity } = attempt.target;
      const prepared = await prepareSessionDeletion(identity);
      attempt.token = prepared.token;
      attempt.unsaved = prepared.unsaved;
      try {
        recovery.save(attempt.target, prepared.token, prepared.unsaved);
        attempt.recoverySaved = true;
      } catch (failure) {
        if (!attempt.cancelled) throw failure;
        try {
          await dismissReservation(attempt);
        } catch (dismissFailure) {
          toastForeground(
            `Cannot confirm reservation dismissal: ${detail(dismissFailure)}`,
            "error",
          );
        }
        toastForeground(`Cannot save deletion recovery: ${detail(failure)}`, "error");
        return;
      }
      if (attempt.cancelled) {
        try {
          await dismissReservation(attempt);
          clearRecovery(attempt, recovery.clear, prepared.token);
        } catch (failure) {
          toastForeground(
            `Cannot confirm session deletion was dismissed: ${detail(failure)}`,
            "error",
          );
        }
        return;
      }
      setPhase("checking");
      for (;;) {
        const status = await sessionDeletionStatus(prepared.token);
        if (attempt.cancelled) return;
        if (status.status === "failed") throw new Error(status.message);
        if (status.status === "ready") break;
        if (status.status !== "pending")
          throw new Error("The session deletion state is unexpected.");
        setPhase("shutdown");
        await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
        if (attempt.cancelled) return;
      }
      recovery.markExecuting(prepared.token);
      attempt.executing = true;
      setPhase("deleting");
      let outcome: "recycled" | "permanently-deleted" | "discarded" | "canceled-or-aborted";
      if (prepared.unsaved) {
        await discardUnsavedSession({ ...identity, token: prepared.token });
        outcome = "discarded";
      } else if (method === "permanent") {
        await deletePreparedSession({ ...identity, token: prepared.token });
        outcome = "permanently-deleted";
      } else {
        const result = await recycleSession({ ...identity, token: prepared.token, decisionId });
        outcome = result.outcome;
        warning = result.warning;
        if (result.cleanupError) {
          attempt.deleted = outcome !== "canceled-or-aborted";
          attempt.canceledOrAborted = outcome === "canceled-or-aborted";
          throw new Error(`${result.cleanupError}${warning ? `; ${warning}` : ""}`);
        }
      }
      clearRecovery(attempt, recovery.clear);
      attempt.token = undefined;
      if (outcome !== "canceled-or-aborted") {
        attempt.deleted = true;
        onDeleted(attempt.target, prepared.unsaved);
      }
      await release(attempt);
      if (warning) {
        const result =
          outcome === "recycled"
            ? "The session was moved to the Recycle Bin"
            : "The session was permanently deleted";
        toastForeground(`${result}, but ${warning}`, "error");
      } else if (outcome === "recycled")
        toastForeground("Session moved to the Recycle Bin.", "success");
      else if (outcome === "permanently-deleted")
        toastForeground("Session permanently deleted.", "success");
      else if (outcome === "discarded") toastForeground("Unsaved session discarded.", "success");
      else
        toastForeground(
          "Session deletion canceled or aborted. The session stopped; reopen it to continue.",
          "info",
        );
      close();
    } catch (failure) {
      if (attempt.cancelled) return;
      attempt.cancelled = true;
      setPhase("canceling");
      let message = detail(failure);
      if (warning && !message.includes(warning)) message += `; ${warning}`;
      let alreadyReported = failure instanceof DeletionDraftSaveFailure;
      if (attempt.executing && attempt.token) {
        try {
          const status = await sessionDeletionStatus(attempt.token);
          if (status.status === "cleanup-failed") {
            attempt.deleted = true;
            setCanRetryCleanup(true);
          } else if (status.status === "ready" && isDefiniteUnsavedRejection(attempt, failure)) {
            attempt.executing = false;
          } else if (
            status.status === "ready" ||
            status.status === "cleaning" ||
            status.status === "executing" ||
            attempt.deleted
          ) {
            if (status.status === "cleaning") attempt.deleted = true;
            setCanCheckCleanup(true);
          }
        } catch (statusFailure) {
          message += ` Cleanup status could not be checked: ${detail(statusFailure)}.`;
          setCanCheckCleanup(true);
        }
      }
      if (attempt.token && !attempt.executing) {
        const preparedToken = attempt.token;
        try {
          await dismissReservation(attempt);
          if (attempt.recoverySaved) {
            recovery.clear(preparedToken);
            attempt.recoverySaved = false;
          }
        } catch (dismissFailure) {
          alreadyReported = false;
          message += ` Cannot confirm reservation dismissal: ${detail(dismissFailure)}.`;
        }
        message += " The session may have stopped; check it before retrying.";
      } else if (attempt.deleted) {
        message = attempt.unsaved
          ? `The unsaved session was closed, but cleanup could not be confirmed: ${message}`
          : `The session was deleted, but cleanup could not be confirmed: ${message}`;
      } else if (attempt.canceledOrAborted) {
        message = `Session deletion was canceled or aborted, but cleanup could not be confirmed: ${message}`;
      } else if (attempt.executing) {
        message += " The deletion outcome may be uncertain; check the session before retrying.";
      } else if (attempt.preparing) {
        message += " The session may have stopped and a deletion guard may remain until restart.";
      }
      attempt.draft?.release();
      attempt.draft = undefined;
      try {
        await releaseDecision(attempt);
      } catch (releaseFailure) {
        alreadyReported = false;
        message += ` Cannot confirm decision release: ${detail(releaseFailure)}.`;
      }
      showError(
        attempt.deleted ? message : `${message} Recoverable draft and attachments are kept.`,
        alreadyReported,
      );
    }
  }

  async function checkCleanup() {
    const attempt = current.current;
    if (!attempt?.token || phase !== "error" || !canManage) return;
    setPhase("checking-cleanup");
    try {
      const status = await sessionDeletionStatus(attempt.token);
      if (status.status === "cleanup-failed") {
        attempt.deleted = true;
        setCanCheckCleanup(false);
        setCanRetryCleanup(true);
        showError(`The session was deleted, but cleanup failed: ${status.message}`);
      } else if (status.status === "cleaning" || status.status === "executing") {
        setPhase("error");
        announceForeground("Session deletion cleanup has not finished. Check again shortly.");
      } else {
        showError("The session deletion cleanup state is unexpected. Check the session.");
      }
    } catch (failure) {
      showError(`Cannot confirm session deletion cleanup: ${detail(failure)}`);
    }
  }

  async function retryCleanup() {
    const attempt = current.current;
    if (!attempt?.deleted || !attempt.token || phase !== "error" || !canManage) return;
    setPhase("cleaning");
    try {
      await retrySessionDeletionCleanup(attempt.token);
      clearRecovery(attempt, recovery.clear);
      attempt.token = undefined;
      attempt.executing = false;
      onDeleted(attempt.target, Boolean(attempt.unsaved));
      toastForeground("Session deletion cleanup completed.", "success");
      close();
    } catch (failure) {
      showError(
        `${attempt.unsaved ? "The unsaved session was closed" : "The session was deleted"}, but cleanup still failed: ${detail(failure)}`,
      );
    }
  }

  if (remote) {
    return <RemoteSessionDeleteDialog target={target} onClose={onClose} finalFocus={finalFocus} />;
  }

  const canCancel = canDismissDeletion(phase);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open && canCancel) {
          if (phase === "error" && current.current?.cancelled) close();
          else void dismiss();
        }
      }}
    >
      <DialogContent initialFocus={title} finalFocus={finalFocus} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Delete session
          </DialogTitle>
          <DialogDescription render={<div />} className="space-y-2">
            <p>
              Delete {target?.label}? This stops work, cancels input and discards queued messages.
              Unsent text and attachments are discarded only after confirmed deletion. If deletion
              is canceled after stopping, reopen the session to continue; stopped work does not
              resume. If no history file exists, the local draft and attachments are discarded
              instead.
            </p>
            <p>{target?.sessionFile}</p>
            <p>The working directory and its files are kept, including chat workspace files.</p>
            <p>
              Extension shutdown handlers can perform actions. Independently started extension work
              may remain invisible, continue after deletion, recreate the file or perform other
              actions. Recycling cannot undo those actions.
            </p>
            <p>
              If Windows cannot recycle the file, it may ask separately before deleting it
              permanently.
            </p>
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void confirm();
          }}
        >
          <FieldGroup>
            <FieldSet
              disabled={phase !== "confirm"}
              // Enter on a radio would otherwise submit the form and delete the session.
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
            >
              <FieldLegend>Deletion method</FieldLegend>
              <Field orientation="horizontal">
                <input
                  type="radio"
                  id="session-recycle"
                  name="session-deletion"
                  checked={method === "recycle"}
                  onChange={() => setMethod("recycle")}
                />
                <FieldLabel htmlFor="session-recycle">Move to Recycle Bin</FieldLabel>
              </Field>
              <Field orientation="horizontal">
                <input
                  type="radio"
                  id="session-permanent"
                  name="session-deletion"
                  checked={method === "permanent"}
                  onChange={() => setMethod("permanent")}
                />
                <FieldLabel htmlFor="session-permanent">Delete permanently</FieldLabel>
              </Field>
            </FieldSet>
            {!canManage && <p>Reconnect before deleting this session.</p>}
            {(recovery.record || recovery.error) && (
              <p>Review the saved session deletion recovery before starting another deletion.</p>
            )}
            {phase === "acquiring" && <p>Preparing the deletion decision.</p>}
            {phase === "settling" && (
              <p ref={progress} tabIndex={-1}>
                Waiting for the draft and attachments.
              </p>
            )}
            {phase === "preparing" && (
              <p ref={progress} tabIndex={-1}>
                Preparing session shutdown.
              </p>
            )}
            {phase === "checking" && (
              <p>Checking session shutdown. You can dismiss without deleting.</p>
            )}
            {phase === "shutdown" && <p>{pendingShutdown}</p>}
            {phase === "deleting" && (
              <p ref={progress} tabIndex={-1}>
                Deleting session. Waiting for Windows if needed.
              </p>
            )}
            {phase === "cleaning" && (
              <p ref={progress} tabIndex={-1}>
                Retrying session deletion cleanup.
              </p>
            )}
            {phase === "checking-cleanup" && (
              <p ref={progress} tabIndex={-1}>
                Checking session deletion cleanup.
              </p>
            )}
            {phase === "canceling" && (
              <p ref={progress} tabIndex={-1}>
                Dismissing session deletion.
              </p>
            )}
            {error && <p>{error}</p>}
            {phase === "error" && (canRetryCleanup || canCheckCleanup) && (
              <p>Check or retry cleanup now, or close and review the session later.</p>
            )}
            <DialogFooter>
              <Button
                ref={cancel}
                type="button"
                variant="outline"
                aria-keyshortcuts={
                  (phase === "error" && (canRetryCleanup || canCheckCleanup)) ||
                  phase === "checking" ||
                  phase === "shutdown"
                    ? undefined
                    : "Alt+C"
                }
                disabled={!canCancel}
                onClick={() => {
                  if (phase === "error" && current.current?.cancelled) close();
                  else void dismiss();
                }}
              >
                {phase === "error" && (canRetryCleanup || canCheckCleanup)
                  ? "Close"
                  : phase === "checking" || phase === "shutdown"
                    ? "Dismiss"
                    : "Cancel"}
              </Button>
              {phase === "error" && canRetryCleanup && (
                <Button type="button" disabled={!canManage} onClick={() => void retryCleanup()}>
                  Retry cleanup
                </Button>
              )}
              {phase === "error" && canCheckCleanup && (
                <Button type="button" disabled={!canManage} onClick={() => void checkCleanup()}>
                  Check cleanup
                </Button>
              )}
              <Button
                type="submit"
                variant="destructive"
                disabled={
                  !canManage || phase !== "confirm" || Boolean(recovery.record || recovery.error)
                }
              >
                Delete session
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  );
}
