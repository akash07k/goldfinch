import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ConversationSelection, OpenConversation } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { pressOnEnter } from "../../action-shortcuts";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { recordFrontendNotification } from "../../notifications/notification-client";
import { chooseWorkingDirectory } from "../../platform/platform";
import { isRemoteMode } from "../../platform/http";
import { isQuitDraftPaused, subscribeQuitDraft } from "../../platform/quit-draft";
import { sessionPathKey } from "../session-path";

type Choice = {
  cwd: string;
  version: number;
  origin: string | undefined;
  sessionId: string | undefined;
};

export function useNewSession({
  selection,
  sessionId,
  isChat,
  canSwitch,
  switchSession,
}: {
  selection: ConversationSelection | null | undefined;
  sessionId: string | undefined;
  isChat: boolean;
  canSwitch: boolean;
  switchSession: (target: OpenConversation) => Promise<boolean>;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const version = useRef(0);
  const attemptedCwd = useRef<string>(undefined);
  const pendingPicker = useRef(false);
  const start = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const browse = useRef<HTMLButtonElement>(null);
  const directory = useRef<HTMLInputElement>(null);
  const current = useRef({ selection, sessionId, canSwitch });
  useLayoutEffect(() => {
    current.current = { selection, sessionId, canSwitch };
  }, [selection, sessionId, canSwitch]);

  useEffect(() => {
    const activeVersion = version;
    const unsubscribe = subscribeQuitDraft(() => {
      if (isQuitDraftPaused()) activeVersion.current++;
    });
    return () => {
      activeVersion.current++;
      unsubscribe();
    };
  }, []);

  function invalidate() {
    version.current++;
    setChoice(null);
  }

  function valid(expected: number, origin: string | undefined, id: string | undefined) {
    const now = current.current;
    return (
      expected === version.current &&
      !isQuitDraftPaused() &&
      now.canSwitch &&
      (origin === undefined
        ? !now.selection
        : Boolean(now.selection && sessionPathKey(now.selection.sessionFile) === origin)) &&
      now.sessionId === id
    );
  }

  function show() {
    if (isQuitDraftPaused()) {
      announceForeground("Quit requested. Session switching is unavailable.");
      return;
    }
    if (!canSwitch) return;
    setError("");
    setChoice({
      cwd: attemptedCwd.current ?? (isChat ? "" : (selection?.cwd ?? "")),
      version: version.current,
      origin: selection ? sessionPathKey(selection.sessionFile) : undefined,
      sessionId,
    });
  }

  async function pick() {
    if (isQuitDraftPaused()) {
      announceForeground("Quit requested. Session switching is unavailable.");
      return;
    }
    if (pendingPicker.current || !canSwitch) return;
    const expected = version.current;
    const origin = selection ? sessionPathKey(selection.sessionFile) : undefined;
    const id = sessionId;
    pendingPicker.current = true;
    setPicking(true);
    setError("");
    try {
      const cwd = await chooseWorkingDirectory().catch((failure: unknown) => {
        const message = failure instanceof Error ? failure.message : String(failure);
        recordFrontendNotification("error", `Cannot choose a working directory: ${message}`);
        throw failure;
      });
      if (!valid(expected, origin, id)) {
        announceForeground(
          "Session selection is no longer available. Directory selection canceled.",
        );
        return;
      }
      if (!cwd) return;
      setChoice((previous) => (previous?.version === expected ? { ...previous, cwd } : previous));
      announceForeground(`Working directory: ${cwd}`);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      if (valid(expected, origin, id)) {
        setError(`Cannot choose a working directory: ${message}`);
        toastForeground(`Cannot choose a working directory: ${message}`, "error");
      } else {
        announceForeground(
          "Session selection is no longer available. Directory selection canceled.",
        );
      }
    } finally {
      pendingPicker.current = false;
      setPicking(false);
      const focused = document.activeElement;
      if (
        expected === version.current &&
        !isQuitDraftPaused() &&
        (focused === document.body || !focused?.isConnected)
      )
        cancel.current?.focus();
    }
  }

  function submit() {
    if (!choice || picking || !choice.cwd) return;
    if (!valid(choice.version, choice.origin, choice.sessionId)) {
      invalidate();
      announceForeground("The session changed or Quit was requested. New session canceled.");
      return;
    }
    const cwd = choice.cwd;
    attemptedCwd.current = cwd;
    setChoice(null);
    void switchSession({ cwd }).then((succeeded) => {
      if (succeeded && attemptedCwd.current === cwd) attemptedCwd.current = undefined;
    });
  }

  const dialog = (
    <Dialog open={choice !== null} onOpenChange={(open) => !open && invalidate()}>
      <DialogContent
        initialFocus={isRemoteMode() ? directory : choice?.cwd ? start : browse}
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>New workspace session</DialogTitle>
          <DialogDescription>
            {isRemoteMode()
              ? "Enter an absolute working directory on the backend machine."
              : "Choose the working directory for the new session."}
          </DialogDescription>
        </DialogHeader>
        {isRemoteMode() ? (
          <Field>
            <FieldLabel htmlFor="backend-working-directory">Backend working directory</FieldLabel>
            <Input
              ref={directory}
              id="backend-working-directory"
              value={choice?.cwd ?? ""}
              aria-describedby="backend-working-directory-description"
              disabled={!canSwitch}
              onChange={(event) => {
                const cwd = event.currentTarget.value;
                setChoice((previous) => (previous ? { ...previous, cwd } : previous));
              }}
              onKeyDown={(event) => pressOnEnter(event, start.current)}
            />
            <FieldDescription id="backend-working-directory-description">
              Use a path on the selected backend, not this computer.
            </FieldDescription>
          </Field>
        ) : (
          <>
            <p>
              {choice?.cwd ? `Working directory: ${choice.cwd}` : "No working directory selected."}
            </p>
            <Button
              ref={browse}
              type="button"
              aria-keyshortcuts="Alt+B"
              disabled={picking || !canSwitch}
              onClick={() => void pick()}
            >
              Browse...
            </Button>
          </>
        )}
        {error && <p>{error}</p>}
        {!canSwitch && <p>Session switching is unavailable.</p>}
        <DialogFooter>
          <Button
            ref={cancel}
            type="button"
            variant="outline"
            aria-keyshortcuts="Alt+C"
            onClick={invalidate}
          >
            Cancel
          </Button>
          <Button
            ref={start}
            type="button"
            aria-keyshortcuts="Alt+S"
            disabled={picking || !canSwitch || !choice?.cwd}
            onClick={submit}
          >
            Start
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  return { dialog, show, invalidate };
}
