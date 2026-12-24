import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ConversationState, SessionDiscovery } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { isUnhandledEscape } from "../escape-key";
import { announceForeground } from "../feedback/foreground-announcement";
import type { Connection } from "../platform/foundation";
import { sessionMessage, sessionNames, sessionReference } from "../sessions/session-names";
import { modalOpen } from "../sessions/session-shortcuts";
import { useNotifications } from "./use-notifications";

export function NotificationArea({
  connection,
  conversation,
  discovery,
}: {
  connection: Connection;
  conversation?: ConversationState;
  discovery?: SessionDiscovery;
}) {
  const names = useMemo(() => sessionNames(discovery, conversation), [discovery, conversation]);
  const [open, setOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const confirmOpen = useRef(false);
  const clearedAll = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const clearAllTrigger = useRef<HTMLButtonElement>(null);
  const focusAfterClear = useRef<{ button: HTMLElement; id?: string }>(undefined);
  const {
    history,
    historyFresh,
    pending,
    pendingFresh,
    error,
    backendError,
    backendAlert,
    delivery,
    clearing,
    clear,
  } = useNotifications(connection);
  useLayoutEffect(() => {
    if (open) heading.current?.focus();
  }, [open]);
  // The list stays disabled until it reloads after a clear, so focus moves then.
  useLayoutEffect(() => {
    const target = focusAfterClear.current;
    if (!target || !historyFresh || clearing) return;
    focusAfterClear.current = undefined;
    if (document.activeElement !== target.button && document.activeElement !== document.body)
      return;
    const next = [
      ...(panel.current?.querySelectorAll<HTMLElement>("[data-notification]") ?? []),
    ].find((item) => item.dataset.notification === target.id);
    (next ?? heading.current)?.focus();
  }, [history, historyFresh, clearing]);
  // A status region inserted with its text is often not read.
  useEffect(() => {
    if (delivery.message) announceForeground(delivery.message);
  }, [delivery.message]);
  useEffect(() => {
    if (backendAlert) announceForeground(backendAlert.message);
  }, [backendAlert]);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        !event.altKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.key.toLowerCase() !== "n" ||
        modalOpen()
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      if (!open) setOpen(true);
      else if (panel.current?.contains(document.activeElement)) {
        // Collapse first so the trigger is read as collapsed.
        flushSync(() => setOpen(false));
        trigger.current?.focus();
      } else {
        setOpen(false);
        announceForeground("Notifications closed.");
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);
  function close() {
    flushSync(() => setOpen(false));
    trigger.current?.focus();
  }
  function setConfirmation(value: boolean) {
    if (value) clearedAll.current = false;
    confirmOpen.current = value;
    setConfirmClear(value);
  }
  return (
    <>
      <Button
        ref={trigger}
        id="notifications-trigger"
        type="button"
        aria-keyshortcuts="Alt+Shift+N"
        aria-expanded={open}
        aria-controls={open ? "notification-panel" : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        Notifications{pendingFresh && pending.length ? ` (${pending.length} pending)` : ""}
      </Button>
      {delivery.message && <p>{delivery.message}</p>}
      {backendError && <p>{backendError}</p>}
      {open && (
        <section
          ref={panel}
          id="notification-panel"
          aria-labelledby="notification-heading"
          onKeyDown={(event) => {
            if (!event.defaultPrevented && isUnhandledEscape(event.nativeEvent)) {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
          }}
        >
          <h2 id="notification-heading" ref={heading} tabIndex={-1}>
            Notifications
          </h2>
          <Button type="button" variant="outline" onClick={close}>
            Close notifications
          </Button>
          {(delivery.queued > 0 || delivery.sending) && (
            <p>
              Frontend notifications waiting to send: {delivery.queued}
              {delivery.sending ? " (one sending)" : ""}. Closing this frontend before delivery
              loses the queue; an interrupted save may be uncertain.
            </p>
          )}
          {delivery.overflow > 0 && (
            <p>Not retained because the queue was full: {delivery.overflow}.</p>
          )}
          {delivery.failed > 0 && <p>Rejected notifications: {delivery.failed}.</p>}
          {delivery.uncertain > 0 && (
            <p>Notifications with uncertain save results: {delivery.uncertain}.</p>
          )}
          {error && <p>{error}</p>}
          {connection !== "connected" && <p>Disconnected. Displayed history may be out of date.</p>}
          {!pendingFresh ? (
            <>
              <h3>Pending inputs</h3>
              <p>Pending inputs are unavailable or being refreshed.</p>
            </>
          ) : pending.length > 0 ? (
            <>
              <h3>Pending inputs</h3>
              <ul>
                {pending.map((item, index) => (
                  <li key={`${item.sessionId}:${item.id}`}>
                    <h4>
                      <span className="sr-only">Pending input {index + 1}: </span>
                      {item.title || "Input requested"}
                    </h4>
                    <p>Session: {sessionReference(names, item.sessionId)}</p>
                    <p>Working directory: {item.cwd}</p>
                    {item.sessionFile && <p>Session file: {item.sessionFile}</p>}
                    <p>Open this session in the session tree to answer.</p>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <h3>History</h3>
          {!historyFresh && <p>History may be out of date or unavailable.</p>}
          {history.length > 0 && (
            <Button
              ref={clearAllTrigger}
              type="button"
              variant="outline"
              disabled={!historyFresh || clearing}
              onClick={() => setConfirmation(true)}
            >
              Clear all
            </Button>
          )}
          {history.length === 0 ? (
            historyFresh ? (
              <p>No recorded notifications.</p>
            ) : null
          ) : (
            <ul>
              {[...history].reverse().map((entry, index, entries) => {
                const label = entry.sessionId
                  ? sessionReference(names, entry.sessionId)
                  : undefined;
                const message =
                  entry.sessionId && label
                    ? sessionMessage(entry.message, entry.sessionId, label)
                    : entry.message;
                return (
                  <li key={entry.id}>
                    <h4 className="whitespace-pre-wrap">
                      <span className="sr-only">Notification {index + 1}: </span>
                      {message}
                    </h4>
                    <p>
                      {entry.source === "backend" ? "Backend" : "Frontend"} ·{" "}
                      {entry.kind === "input" ? "Historical input request" : entry.kind} ·{" "}
                      {new Date(entry.createdAt).toLocaleString()}
                    </p>
                    {label && <p>Session: {label}</p>}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!historyFresh || clearing}
                      aria-label={`Clear notification: ${message}`}
                      data-notification={entry.id}
                      onClick={(event) => {
                        const button = event.currentTarget;
                        const focused = document.activeElement === button;
                        const neighbour = (entries[index + 1] ?? entries[index - 1])?.id;
                        focusAfterClear.current = undefined;
                        void clear(entry.id).then((cleared) => {
                          if (focused)
                            focusAfterClear.current = {
                              button,
                              id: cleared ? neighbour : entry.id,
                            };
                        });
                      }}
                    >
                      Clear
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <Dialog open={confirmClear} onOpenChange={setConfirmation}>
            <DialogContent
              showCloseButton={false}
              finalFocus={() =>
                !clearedAll.current && clearAllTrigger.current?.isConnected
                  ? clearAllTrigger.current
                  : heading.current
              }
            >
              <DialogHeader>
                <DialogTitle>Clear shared notification history?</DialogTitle>
                <DialogDescription>
                  This clears notification history for everyone connected to this backend. Pending
                  inputs are not cleared.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  aria-keyshortcuts="Alt+C"
                  onClick={() => setConfirmation(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={!historyFresh || clearing}
                  onClick={() => {
                    void clear().then((cleared) => {
                      if (cleared && confirmOpen.current) {
                        clearedAll.current = true;
                        setConfirmation(false);
                      }
                    });
                  }}
                >
                  Clear shared history
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </section>
      )}
    </>
  );
}
