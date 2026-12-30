import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { loadSessionTrust, saveSessionTrust } from "../conversation/conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { isQuitDraftPaused, registerQuitDraft } from "../platform/quit-draft";
import { modalOpen } from "./session-shortcuts";

type Trust = Awaited<ReturnType<typeof loadSessionTrust>>;
export type SessionTrustControl = {
  show: (
    sessionId: string,
    argument: string | undefined,
    canPresent: () => boolean,
  ) => boolean | Promise<void>;
};

export function SessionTrustDialog({
  sessionId,
  controlRef,
}: {
  sessionId: string | undefined;
  controlRef: Ref<SessionTrustControl>;
}) {
  const [trust, setTrust] = useState<Trust | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pending = useRef(false);
  const savedDuring = useRef(false);
  const returnFocus = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(
    () =>
      registerQuitDraft({
        async prepare() {
          if (pending.current) throw new Error("Wait for the trust decision to finish saving.");
        },
        async settle() {
          if (pending.current) throw new Error("Wait for the trust decision to finish saving.");
        },
      }),
    [],
  );

  useImperativeHandle(controlRef, () => ({
    show(id, argument, canPresent) {
      if (argument) return Promise.reject(new Error("/trust takes no arguments."));
      if (id !== sessionId || !canPresent() || modalOpen()) return false;
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      return (async () => {
        const value = await loadSessionTrust(id);
        if (!canPresent() || modalOpen()) throw new Error("The conversation or draft changed.");
        setError("");
        setNotice("");
        savedDuring.current = false;
        setTrust(value);
      })();
    },
  }));

  function close() {
    if (pending.current) return;
    setTrust(null);
    if (error) announceForeground("Trust save could not be confirmed.");
    else if (!savedDuring.current) announceForeground("Trust dialog closed without saving.");
  }

  async function save(trusted: boolean) {
    if (!trust || pending.current) return;
    if (isQuitDraftPaused()) {
      announceForeground("Quit is in progress.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await saveSessionTrust(trust.sessionId, trusted);
      savedDuring.current = true;
      setTrust({ ...trust, saved: { path: trust.cwd, trusted } });
      const message = `Saved ${trusted ? "trust" : "denial"} for this directory in Pi's shared store. Reopen affected sessions for the change to take effect.`;
      setNotice(message);
      announceForeground(message);
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : "Cannot save project trust.";
      setNotice("");
      const message = `${detail} Close and reopen /trust to check the saved decision before retrying.`;
      setError(message);
      toastForeground(message, "error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog open={trust !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent initialFocus={title} finalFocus={returnFocus} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Project trust
          </DialogTitle>
          <DialogDescription>
            This decision is shared with Pi. Trust permits protected project resources to load; it
            does not sandbox tools.
          </DialogDescription>
        </DialogHeader>
        {trust && (
          <>
            <p>Working directory: {trust.cwd}</p>
            <p>
              Saved decision:{" "}
              {trust.saved
                ? `${trust.saved.trusted ? "Trusted" : "Not trusted"} (${trust.saved.path})`
                : "No saved decision"}
            </p>
            <p>Current session: {trust.activeTrusted ? "Trusted" : "Not trusted"}</p>
            <p>Changes apply to this directory and take effect when sessions are reopened.</p>
            {error && <p>{error}</p>}
            {notice && <p>{notice}</p>}
          </>
        )}
        <DialogFooter>
          <Button
            type="button"
            aria-keyshortcuts="Alt+T"
            data-shortcut="Alt+T"
            className="after:ml-2 after:text-muted-foreground after:content-[attr(data-shortcut)]"
            disabled={busy || Boolean(error)}
            onClick={() => void save(true)}
          >
            Trust directory
          </Button>
          <Button
            type="button"
            aria-keyshortcuts="Alt+D"
            data-shortcut="Alt+D"
            className="after:ml-2 after:text-muted-foreground after:content-[attr(data-shortcut)]"
            disabled={busy || Boolean(error)}
            onClick={() => void save(false)}
          >
            Don't trust
          </Button>
          <Button type="button" disabled={busy} onClick={close}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
