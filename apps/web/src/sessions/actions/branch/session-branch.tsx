import { useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from "react";
import { fuzzyFilter } from "@earendil-works/pi-tui/dist/fuzzy.js";
import {
  sessionPrefix,
  type OpenConversation,
  type SessionBranch,
  type SessionHistory,
} from "contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  createSessionBranch,
  loadSessionHistory,
  releaseClearedSession,
} from "../../../conversation/conversation";
import { captureRequestOwner } from "../../../platform/http";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { modalOpen } from "../../session-shortcuts";
import { useDeferredErrorToast } from "../../../feedback/use-deferred-error-toast";
import { useFrontendDrafts } from "../../../composer/draft/frontend-drafts";
import { useSessionReferences } from "../../session-references";
import { useRetryFocus } from "../../../settings/use-retry-focus";

type Kind = SessionBranch["kind"];
export type SessionBranchControl = {
  show: (
    sessionId: string,
    kind: Kind,
    argument: string | undefined,
    canPresent: () => boolean,
  ) => boolean | Promise<void>;
};

type Picker = {
  sessionId: string;
  generation: number;
  canPresent: () => boolean;
  history?: SessionHistory;
  error?: string;
};

export function SessionBranch({
  sessionId,
  controlRef,
  generation,
  isDraftMounted,
  switchSession,
}: {
  sessionId: string | undefined;
  controlRef: Ref<SessionBranchControl>;
  generation: RefObject<number>;
  isDraftMounted: (sessionFile: string) => boolean;
  switchSession: (target: OpenConversation) => Promise<boolean>;
}) {
  const [picker, setPicker] = useState<Picker | null>(null);
  const [unsaved, setUnsaved] = useState<{ sessionFile: string; text: string }[]>([]);
  const [review, setReview] = useState<number>();
  const [search, setSearch] = useState("");
  const searched = useRef(false);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const discarded = useRef(false);
  const pickerTitle = useRef<HTMLHeadingElement>(null);
  const keepRetryFocus = useRetryFocus(() => pickerTitle.current);
  const pickerToken = useRef(0);
  const mounted = useRef(true);
  const { report: reportError } = useDeferredErrorToast();
  const references = useSessionReferences();
  const { store, error: storageError } = useFrontendDrafts();

  useEffect(() => {
    mounted.current = true;
    const token = pickerToken;
    return () => {
      mounted.current = false;
      token.current++;
    };
  }, []);

  function closePicker() {
    pickerToken.current++;
    setPicker(null);
  }

  function run(request: SessionBranch, startedAt: number, canPresent: () => boolean) {
    const same = () => mounted.current && generation.current === startedAt && canPresent();
    const sameOwner = captureRequestOwner();
    const label = references.capture(request.sessionId);
    void Promise.resolve().then(async () => {
      if (!same()) {
        if (mounted.current)
          announceForeground(
            "Session creation canceled because the conversation or draft changed.",
          );
        return;
      }
      announceForeground("Creating session.");
      try {
        const result = await createSessionBranch(request);
        if (result.status === "cancelled") {
          if (same()) announceForeground("Session creation was canceled by an extension.");
          else toastForeground("Session creation was canceled by an extension.", "info");
          return;
        }
        if (!mounted.current) return;
        if (request.kind === "fork") {
          try {
            if (!result.selectedText)
              throw new Error("The fork response did not include its text.");
            if (!store) throw new Error(storageError ?? "Local draft storage is unavailable.");
            if (isDraftMounted(result.sessionFile))
              throw new Error("The destination editor is already open.");
            store.saveNew({
              cwd: result.cwd,
              sessionFile: result.sessionFile,
              persistence: "uncertain",
              draft: result.selectedText,
            });
          } catch (failure) {
            const detail = failure instanceof Error ? failure.message : String(failure);
            const text = result.selectedText;
            if (text)
              setUnsaved((current) => [...current, { sessionFile: result.sessionFile, text }]);
            const message = `Session created, but the fork text could not be saved locally for ${result.sessionFile}: ${detail}`;
            reportError(
              message,
              () => `Session created from ${label()}: ${message}`,
              `${request.sessionId}\0${message}`,
            );
            return;
          }
        }
        if (!same()) {
          toastForeground("Session created in the background.", "info");
          return;
        }
        if (!(await switchSession({ cwd: result.cwd, sessionFile: result.sessionFile }))) {
          reportError(
            "Session created in the background, but could not be opened.",
            () => `Session created from ${label()}, but could not be opened.`,
            `${request.sessionId}\0open`,
          );
          return;
        }
        if (request.kind === "clear") {
          try {
            if (!sameOwner()) throw new Error("The backend connection changed.");
            const release = await releaseClearedSession(request.sessionId, result.sessionId);
            announceForeground(
              release.status === "shared"
                ? "New session opened. The source remains open because another frontend is viewing it."
                : "New session opened. The source session was closed and can be reopened.",
            );
          } catch (failure) {
            const detail = failure instanceof Error ? failure.message : String(failure);
            const message = `New session opened, but the source could not be released: ${detail}`;
            reportError(
              message,
              () => `${sessionPrefix(label())}${message}`,
              `${request.sessionId}\0release`,
            );
          }
          return;
        }
        announceForeground(
          request.kind === "fork"
            ? "Fork opened. Historical attachments must be added again."
            : "New session opened. The source remains available.",
        );
      } catch (failure) {
        const detail = failure instanceof Error ? failure.message : "Cannot create session.";
        const message = `${detail} Check session controls before retrying; the new session may already exist.`;
        reportError(
          message,
          () => `${sessionPrefix(label())}${message}`,
          `${request.sessionId}\0${message}`,
        );
      }
    });
  }

  function loadFork(owner: Picker) {
    const { sessionId: id, generation: startedAt, canPresent } = owner;
    if (generation.current !== startedAt || !canPresent()) {
      closePicker();
      announceForeground("The conversation or draft changed. Reopen fork.");
      return;
    }
    const label = references.capture(id);
    const token = ++pickerToken.current;
    setSearch("");
    searched.current = false;
    setPicker({ sessionId: id, generation: startedAt, canPresent });
    announceForeground("Loading fork history.");
    void loadSessionHistory(id).then(
      (history) => {
        if (!mounted.current || token !== pickerToken.current) return;
        if (history.sessionId !== id || generation.current !== startedAt || !canPresent()) {
          closePicker();
          announceForeground("The conversation or draft changed. Reopen fork.");
          return;
        }
        setPicker({ sessionId: id, generation: startedAt, canPresent, history });
        announceForeground(
          history.entries.some((entry) => entry.forkable)
            ? "Fork history loaded."
            : "No user messages with text to fork.",
        );
      },
      (failure: unknown) => {
        if (!mounted.current || token !== pickerToken.current) return;
        const error = failure instanceof Error ? failure.message : "Cannot load history.";
        setPicker({ sessionId: id, generation: startedAt, canPresent, error });
        const contextual = () => `Fork in session ${label()}: ${error}`;
        reportError(
          generation.current === startedAt && canPresent() ? error : contextual(),
          contextual,
          `${id}\0${error}`,
        );
      },
    );
  }

  useImperativeHandle(controlRef, () => ({
    show(id, kind, argument, canPresent) {
      if (argument && kind !== "clear")
        return Promise.reject(new Error(`/${kind} takes no arguments.`));
      if (id !== sessionId || !canPresent() || modalOpen()) return false;
      const startedAt = generation.current;
      if (kind !== "fork") {
        run(
          kind === "clear"
            ? { sessionId: id, kind, ...(argument ? { name: argument } : {}) }
            : { sessionId: id, kind },
          startedAt,
          canPresent,
        );
        return true;
      }
      loadFork({ sessionId: id, generation: startedAt, canPresent });
      return true;
    },
  }));

  const currentPicker =
    picker && picker.sessionId === sessionId && picker.generation === generation.current
      ? picker
      : null;
  const entryText = (entry: SessionHistory["entries"][number]) =>
    entry.bookmark ? `[${entry.bookmark}] ${entry.label}` : entry.label;
  // Newest first.
  const forkable =
    currentPicker?.history?.entries.filter((entry) => entry.forkable).reverse() ?? [];
  const entries = search.trim() ? fuzzyFilter(forkable, search, entryText) : forkable;
  const matchCount = entries.length;
  const pickerOpen = currentPicker !== null;

  useEffect(() => {
    if (!pickerOpen || !searched.current) return;
    const timer = window.setTimeout(() => {
      const messages = `${matchCount} ${matchCount === 1 ? "message" : "messages"}`;
      announceForeground(
        !search.trim()
          ? `Search cleared. ${messages}.`
          : matchCount
            ? `${messages} found.`
            : "No matching messages.",
      );
    }, 500);
    return () => window.clearTimeout(timer);
  }, [pickerOpen, search, matchCount]);

  return (
    <>
      {unsaved.map((item, index) => (
        <Button
          key={index}
          type="button"
          onClick={() => {
            discarded.current = false;
            setReview(index);
          }}
        >
          Review unsaved fork text for {item.sessionFile}
        </Button>
      ))}
      <Dialog open={review !== undefined} onOpenChange={(open) => !open && setReview(undefined)}>
        <DialogContent
          initialFocus={reviewTitle}
          // Discarding removes the button that opened the dialog.
          finalFocus={() =>
            (discarded.current && document.getElementById("conversation-draft")) || true
          }
          showCloseButton={false}
        >
          <DialogHeader>
            <DialogTitle ref={reviewTitle} tabIndex={-1}>
              Unsaved fork text
            </DialogTitle>
            <DialogDescription>
              The destination is {review === undefined ? "" : unsaved[review]?.sessionFile}. The
              text was not saved and is available only while this frontend remains open. The source
              history may still contain the original text.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="unsaved-fork-text">Fork text</FieldLabel>
            <Textarea
              id="unsaved-fork-text"
              value={review === undefined ? "" : (unsaved[review]?.text ?? "")}
              readOnly
              rows={8}
            />
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                discarded.current = true;
                setUnsaved((current) => current.filter((_, index) => index !== review));
                setReview(undefined);
              }}
            >
              Discard text
            </Button>
            <Button type="button" variant="outline" onClick={() => setReview(undefined)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog open={currentPicker !== null} onOpenChange={(open) => !open && closePicker()}>
        <DialogContent initialFocus={pickerTitle} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle ref={pickerTitle} tabIndex={-1}>
              Fork session
            </DialogTitle>
            <DialogDescription>
              Choose a user message. The new session starts before it and restores its text.
              Historical attachments must be added again.
            </DialogDescription>
          </DialogHeader>
          {currentPicker?.error && <p>{currentPicker.error}</p>}
          {currentPicker && !currentPicker.history && !currentPicker.error && (
            <p>Loading history...</p>
          )}
          {currentPicker?.history && !forkable.length && <p>No user messages with text to fork.</p>}
          {forkable.length > 0 && (
            <Field>
              <FieldLabel htmlFor="fork-search">Search messages</FieldLabel>
              <Input
                id="fork-search"
                type="search"
                value={search}
                onChange={(event) => {
                  searched.current = true;
                  setSearch(event.currentTarget.value);
                }}
              />
            </Field>
          )}
          {forkable.length > 0 && !entries.length && <p>No matching messages.</p>}
          {currentPicker?.history && entries.length > 0 && (
            <ul className="max-h-[50vh] overflow-auto">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      if (!currentPicker.history) return;
                      const request: SessionBranch = {
                        sessionId: currentPicker.sessionId,
                        kind: "fork",
                        targetId: entry.id,
                        expectedLeafId: currentPicker.history.leafId,
                      };
                      const { generation: startedAt, canPresent } = currentPicker;
                      closePicker();
                      run(request, startedAt, canPresent);
                    }}
                  >
                    {entryText(entry)}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            {currentPicker?.error && (
              <Button
                type="button"
                onClick={(event) => {
                  keepRetryFocus(event.currentTarget);
                  loadFork(currentPicker);
                }}
              >
                Retry
              </Button>
            )}
            <Button type="button" variant="outline" aria-keyshortcuts="Alt+C" onClick={closePicker}>
              Cancel
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
