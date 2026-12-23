import { useLayoutEffect, useRef, useState } from "react";
import type { SystemPromptResult } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { HttpError } from "../../platform/http";
import { isQuitDraftPaused, registerQuitDraft } from "../../platform/quit-draft";
import { changeSystemPrompt, loadSystemPrompt } from "./system-prompt-api";
import { EffectiveSystemPromptView } from "./effective-system-prompt";
import { SystemPromptFields } from "./system-prompt-fields";
import { useLatestRead } from "../use-latest-read";
import { useRetryFocus } from "../use-retry-focus";

type Selection = Pick<SystemPromptResult, "scope" | "file" | "sessionId">;
type Confirmation = "remove" | "revert" | "close" | "reload";

export function SystemPromptDialog({
  sessionId,
  available,
  sessionReady = false,
}: {
  sessionId?: string;
  available: boolean;
  sessionReady?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<SystemPromptResult>();
  const [requested, setRequested] = useState<Selection>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [needsReload, setNeedsReload] = useState(false);
  const [confirm, setConfirm] = useState<Confirmation>();
  const pending = useRef(false);
  const { reading, isReading, start: startRead, invalidate: invalidateRead } = useLatestRead();
  const readSession = useRef<string>(undefined);
  const title = useRef<HTMLHeadingElement>(null);
  const confirmation = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  const confirmationOpener = useRef<HTMLElement>(null);
  const keepFocus = useRetryFocus(() => title.current);
  const dirty = Boolean(state && draft !== (state.content ?? ""));
  const sessionChanged = state?.scope === "project" && state.sessionId !== sessionId;

  useLayoutEffect(() => {
    if (
      isReading() &&
      (!available || (readSession.current !== undefined && readSession.current !== sessionId))
    ) {
      invalidateRead();
      const message = available
        ? "The selected conversation changed. Reload the prompt file before continuing."
        : "Connection changed. Reload the prompt file before continuing.";
      setError(message);
      toastForeground(message, "error");
    }
  }, [sessionId, available, isReading, invalidateRead]);

  useLayoutEffect(() => {
    if (confirm) confirmation.current?.focus();
    else if (open && wasConfirming.current) {
      const opener = confirmationOpener.current;
      const focused = document.activeElement;
      if (focused === document.body || !focused?.isConnected)
        (opener?.isConnected && !opener.matches(':disabled, [aria-disabled="true"]')
          ? opener
          : title.current
        )?.focus();
    }
    wasConfirming.current = Boolean(confirm);
  }, [confirm, open]);

  useLayoutEffect(() => {
    if (!open) return;
    const check = async () => {
      if (pending.current || isReading())
        throw new Error("Wait for the prompt file operation to finish.");
      if (dirty || needsReload)
        throw new Error("Save or discard the system prompt draft before quitting.");
    };
    return registerQuitDraft({ prepare: check, settle: check });
  }, [open, dirty, needsReload, isReading]);

  function select(selection: Selection, successMessage?: string) {
    if (pending.current || !available) return;
    if (isQuitDraftPaused()) {
      announceForeground("Quit is in progress.");
      return;
    }
    readSession.current = selection.scope === "project" ? selection.sessionId : undefined;
    setRequested(selection);
    const operation = startRead();
    // Keep the failure and its Retry button in place until the retry has a result.
    if (state) setError("");
    void loadSystemPrompt(selection)
      .then((loaded) => {
        if (!operation.active()) return;
        setState(loaded);
        setDraft(loaded.content ?? "");
        setNeedsReload(false);
        setError("");
        setNotice(successMessage ?? "");
        if (successMessage) announceForeground(successMessage);
      })
      .catch((reason: unknown) => {
        if (!operation.active()) return;
        const message = reason instanceof Error ? reason.message : "Cannot load the prompt file.";
        setError(message);
        toastForeground(message, "error");
      })
      .finally(operation.finish);
  }

  function selection(value: SystemPromptResult): Selection {
    return {
      scope: value.scope,
      file: value.file,
      ...(value.scope === "project" ? { sessionId: value.sessionId } : {}),
    };
  }

  async function change(action: "save" | "remove") {
    if (!state || pending.current || isReading() || sessionChanged || !available) return;
    if (isQuitDraftPaused()) {
      announceForeground("Quit is in progress.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    const target = selection(state);
    try {
      await changeSystemPrompt(
        action === "save"
          ? { ...target, action, revision: state.revision, content: draft }
          : { ...target, action, revision: state.revision },
      );
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Cannot change the prompt file.";
      const confirmedFailure =
        reason instanceof HttpError && reason.status >= 400 && reason.status < 500 && reason.code;
      if (!confirmedFailure) setNeedsReload(true);
      const description = confirmedFailure
        ? message
        : `${message} The outcome is unconfirmed; reload before retrying.`;
      setError(description);
      toastForeground(description, "error");
      pending.current = false;
      setBusy(false);
      return;
    }
    try {
      const loaded = await loadSystemPrompt(target);
      setState(loaded);
      setDraft(loaded.content ?? "");
      setNeedsReload(false);
      setNotice(
        `Prompt file ${action === "save" ? "saved" : "removed"}. Reload an open conversation to apply the change.`,
      );
      announceForeground(`Prompt file ${action === "save" ? "saved" : "removed"}.`);
    } catch {
      setNeedsReload(true);
      const message =
        "The change succeeded, but the file could not be reloaded. Copy your draft before reloading.";
      setError(message);
      toastForeground(message, "error");
    } finally {
      pending.current = false;
      setBusy(false);
      setConfirm(undefined);
    }
  }

  function close() {
    if (pending.current) return;
    if (isReading()) invalidateRead();
    if (dirty || needsReload) setConfirm("close");
    else setOpen(false);
  }

  function confirmed() {
    if (!state) return;
    const action = confirm;
    setConfirm(undefined);
    if (action === "close") setOpen(false);
    else if (action === "revert") setDraft(state.content ?? "");
    else if (action === "reload") select(selection(state), "Prompt file reloaded.");
    else if (action === "remove") void change("remove");
  }

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!available}
        onClick={() => {
          setOpen(true);
          setState(undefined);
          setDraft("");
          setConfirm(undefined);
          setNeedsReload(false);
          setNotice("");
          setError("");
          select({ scope: "global", file: "replacement" }, "Prompt file loaded.");
        }}
      >
        Edit system prompts
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) {
            if (confirm) setConfirm(undefined);
            else close();
          }
        }}
      >
        <DialogContent
          initialFocus={title}
          finalFocus={trigger}
          showCloseButton={false}
          className="max-h-[calc(100vh-2rem)] overflow-y-auto"
          onFocusCapture={(event) => {
            if (!confirm && event.target instanceof HTMLElement)
              confirmationOpener.current = event.target;
          }}
        >
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1}>
              System prompts
            </DialogTitle>
            <DialogDescription>
              These files are shared with Pi and other Pi applications.
            </DialogDescription>
          </DialogHeader>
          {confirm ? (
            <>
              <h3 ref={confirmation} tabIndex={-1}>
                {confirm === "remove" ? "Remove prompt file?" : "Discard the unsaved draft?"}
              </h3>
              <p>
                {confirm === "remove"
                  ? `Pi's normal fallback will apply.${state?.linked ? " The symbolic link will be removed; its target will remain." : ""}${dirty ? " The unsaved draft will be discarded." : ""}`
                  : "Copy anything you want to keep before continuing."}
              </p>
              <DialogFooter>
                <Button
                  type="button"
                  aria-keyshortcuts="Alt+C"
                  onClick={() => setConfirm(undefined)}
                >
                  Keep editing
                </Button>
                <Button type="button" variant="destructive" onClick={confirmed}>
                  {confirm === "remove" ? "Remove file" : "Discard draft"}
                </Button>
              </DialogFooter>
            </>
          ) : null}
          <div hidden={Boolean(confirm)} className={confirm ? "hidden" : "grid gap-4"}>
            <p>
              SYSTEM.md replaces Pi's default prompt; APPEND_SYSTEM.md adds instructions. Pi can
              still add other prompt sections.
            </p>
            <p>
              Each trusted project file takes precedence over its corresponding global file, even
              when empty. Trust changes require reopening the session. Reload an open conversation
              to apply prompt changes.
            </p>
            <EffectiveSystemPromptView
              sessionId={sessionId}
              available={available && sessionReady}
            />
            {error && <p>{error}</p>}
            {notice && <p>{notice}</p>}
            {!available && <p>Reconnect before changing prompt files. Your draft is retained.</p>}
            {!state && (!error || reading) && <p>Loading prompt file...</p>}
            {!state && error && (
              <Button
                type="button"
                disabled={busy || reading || !available}
                onClick={(event) => {
                  keepFocus(event.currentTarget);
                  select({ scope: "global", file: "replacement" }, "Prompt file loaded.");
                }}
              >
                Retry
              </Button>
            )}
            {state && (
              <SystemPromptFields
                state={state}
                sessionId={sessionId}
                draft={draft}
                busy={busy || reading}
                writing={busy}
                requested={reading ? requested : undefined}
                available={available}
                dirty={dirty}
                needsReload={needsReload}
                onSelect={(next) => select(next, "Prompt file loaded.")}
                onDraft={setDraft}
                onSave={() => void change("save")}
                onRemove={() => setConfirm("remove")}
                onRevert={() => setConfirm("revert")}
                onReload={() =>
                  dirty || needsReload
                    ? setConfirm("reload")
                    : select(selection(state), "Prompt file reloaded.")
                }
              />
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={close}>
                Close prompt editor
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
