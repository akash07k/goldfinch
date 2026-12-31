import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toastForeground } from "../../feedback/foreground-toast";
import { captureRequestOwner } from "../../platform/http";
import { useRetryFocus } from "../../settings/use-retry-focus";
import {
  dismissSessionDeletion,
  retrySessionDeletionCleanup,
  sessionDeletionStatus,
} from "../navigation/session-discovery";
import type { DeletionTarget } from "./session-delete";
import {
  recoveryEndpoint,
  type useSessionDeletionRecovery,
} from "./session-deletion-recovery-store";
import { errorText as recoveryError } from "../../error-text";

export function SessionDeletionRecovery({
  recovery,
  canManage,
  onDeleted,
  finalFocus,
}: {
  recovery: ReturnType<typeof useSessionDeletionRecovery>;
  canManage: boolean;
  onDeleted: (target: DeletionTarget, unsaved: boolean) => void;
  finalFocus?: () => HTMLElement | null;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(false);
  const [dismiss, setDismiss] = useState(false);
  const [error, setError] = useState("");
  const [forget, setForget] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const forgetConfirm = useRef<HTMLButtonElement>(null);
  const forgetWarning = useId();
  const checkButton = useRef<HTMLButtonElement>(null);
  // "Retry cleanup" and "Dismiss deletion" go away when used.
  const keepFocus = useRetryFocus(() => checkButton.current);
  const restoreFocus = useRef(false);
  const record = recovery.record;
  useLayoutEffect(() => {
    if (restoreFocus.current && !record && !recovery.error) {
      restoreFocus.current = false;
      finalFocus?.()?.focus();
    }
  }, [record, recovery.error, finalFocus]);
  useLayoutEffect(() => {
    if (forget) forgetConfirm.current?.focus();
  }, [forget]);
  if (!record && !recovery.error) return null;

  function close() {
    setOpen(false);
    setRetry(false);
    setDismiss(false);
    setError("");
    setForget(false);
  }

  function clearAndClose(clear: () => void) {
    restoreFocus.current = true;
    try {
      clear();
      setOpen(false);
    } catch (failure) {
      restoreFocus.current = false;
      throw failure;
    }
  }

  async function check() {
    if (!record || !canManage || busy) return;
    setBusy(true);
    setRetry(false);
    setDismiss(false);
    setError("");
    try {
      if (record.endpoint !== recoveryEndpoint())
        throw new Error("This recovery belongs to another backend.");
      const owns = captureRequestOwner();
      const status = await sessionDeletionStatus(record.token);
      if (!owns() || record.endpoint !== recoveryEndpoint())
        throw new Error("The backend connection changed while checking cleanup.");
      if (status.status === "cleanup-failed") {
        setRetry(true);
        setError(`Session deletion cleanup failed: ${status.message}`);
      } else if (status.status === "cleaning" || status.status === "executing") {
        setError("The deletion or cleanup is still in progress. Check again shortly.");
      } else if (status.status === "ready" || status.status === "pending") {
        setDismiss(true);
        setError(
          status.status === "pending"
            ? "Session shutdown is pending. You can dismiss the deletion reservation."
            : record.executionStarted === false
              ? "Deletion has not started. You can dismiss the deletion reservation."
              : "The reservation is ready, but the deletion outcome is uncertain. You can dismiss the reservation.",
        );
      } else {
        setError("Cleanup could not be confirmed. Check the session before taking further action.");
      }
    } catch (failure) {
      const uncertainty =
        record.executionStarted === false ? "" : " The deletion outcome remains uncertain.";
      setError(
        `Cannot confirm session deletion cleanup (${recoveryError(failure)}).${uncertainty} Check the session before forgetting this recovery.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function dismissDeletion() {
    if (!record || !canManage || !dismiss || busy) return;
    setBusy(true);
    setDismiss(false);
    try {
      if (record.endpoint !== recoveryEndpoint())
        throw new Error("This recovery belongs to another backend.");
      const owns = captureRequestOwner();
      await dismissSessionDeletion(record.token);
      if (!owns() || record.endpoint !== recoveryEndpoint())
        throw new Error("The backend connection changed while dismissing deletion.");
      if (record.executionStarted === false) {
        clearAndClose(() => recovery.clear(record.token));
        toastForeground("Session deletion dismissed. No deletion was started.", "info");
      } else {
        setError(
          "The reservation was dismissed, but the deletion outcome is still uncertain. Check the session before forgetting this recovery.",
        );
      }
    } catch (failure) {
      setError(`Cannot confirm dismissal of session deletion: ${recoveryError(failure)}`);
    } finally {
      setBusy(false);
    }
  }

  async function retryCleanup() {
    if (!record || !canManage || !retry || busy) return;
    setBusy(true);
    setRetry(false);
    try {
      if (record.endpoint !== recoveryEndpoint())
        throw new Error("This recovery belongs to another backend.");
      const owns = captureRequestOwner();
      await retrySessionDeletionCleanup(record.token);
      if (!owns() || record.endpoint !== recoveryEndpoint())
        throw new Error("The backend connection changed while retrying cleanup.");
      onDeleted(record.target, record.unsaved);
      try {
        clearAndClose(() => recovery.clear(record.token));
        toastForeground("Session deletion cleanup completed.", "success");
      } catch (failure) {
        setError(
          `Cleanup completed, but its recovery record could not be removed: ${recoveryError(failure)}`,
        );
      }
    } catch (failure) {
      setError(
        `Cannot confirm session deletion cleanup: ${recoveryError(failure)}. Check again before retrying.`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        Review session deletion cleanup
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy) {
            if (next) setOpen(true);
            else close();
          }
        }}
      >
        <DialogContent initialFocus={title} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1}>
              Session deletion cleanup
            </DialogTitle>
            <DialogDescription>
              Check the saved deletion before retrying cleanup. Checking or retrying does not delete
              the session again.
            </DialogDescription>
          </DialogHeader>
          {record && (
            <p>
              {record.target.label}: {record.target.sessionFile}
            </p>
          )}
          {!canManage && <p>Reconnect before checking cleanup.</p>}
          {recovery.error && <p>Cannot read the recovery record: {recovery.error}</p>}
          <p role="status" className={error ? undefined : "sr-only"}>
            {error}
          </p>
          {forget && (
            <p id={forgetWarning}>
              Forgetting removes the recovery record. It does not confirm whether the session was
              deleted or cleanup finished. A deletion guard may remain until the backend restarts.
            </p>
          )}
          <DialogFooter>
            <Button type="button" disabled={busy} onClick={close}>
              Close
            </Button>
            {record && (
              <Button
                ref={checkButton}
                type="button"
                disabled={!canManage || busy}
                onClick={() => void check()}
              >
                Check cleanup
              </Button>
            )}
            {retry && (
              <Button
                type="button"
                disabled={!canManage || busy}
                onClick={(event) => {
                  keepFocus(event.currentTarget);
                  void retryCleanup();
                }}
              >
                Retry cleanup
              </Button>
            )}
            {dismiss && (
              <Button
                type="button"
                disabled={!canManage || busy}
                onClick={(event) => {
                  keepFocus(event.currentTarget);
                  void dismissDeletion();
                }}
              >
                Dismiss deletion
              </Button>
            )}
            {!forget && (
              <Button type="button" disabled={busy} onClick={() => setForget(true)}>
                Forget recovery
              </Button>
            )}
            {forget && (
              <Button
                ref={forgetConfirm}
                type="button"
                aria-describedby={forgetWarning}
                disabled={busy}
                onClick={() => {
                  try {
                    clearAndClose(() => {
                      if (record) recovery.clear(record.token);
                      else recovery.forgetInvalid();
                    });
                    setForget(false);
                  } catch (failure) {
                    setError(`Cannot remove the recovery record: ${recoveryError(failure)}`);
                  }
                }}
              >
                Confirm forget
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
