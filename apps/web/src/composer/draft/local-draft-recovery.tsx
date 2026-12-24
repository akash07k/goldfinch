import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { pauseDeletionDraft } from "../../sessions/recovery/deletion-draft";
import { sessionPathKey } from "../../sessions/session-path";
import { useRetryFocus } from "../../settings/use-retry-focus";
import { useFrontendDrafts } from "./frontend-drafts";
import type { createLocalDrafts, StoredDraft } from "./local-drafts";
import type { RemoteDraft } from "./draft-coordination";
import { RemoteDraftDelete } from "./remote-draft-delete";

type Target =
  | { kind: "local"; capture: ReturnType<ReturnType<typeof createLocalDrafts>["captureOwn"]> }
  | { kind: "remote"; capture: RemoteDraft };
type DeleteOperation = {
  control?: ReturnType<typeof pauseDeletionDraft>;
  abort?: AbortController;
  committing?: boolean;
};

function folderName(cwd: string) {
  return cwd.split(/[\\/]/u).filter(Boolean).at(-1) ?? cwd;
}

function createDraftReview(
  store: ReturnType<typeof createLocalDrafts> | undefined,
  focusAfterRemoval: () => void,
) {
  let state: { drafts: ReturnType<NonNullable<typeof store>["list"]>; error: string } = {
    drafts: [],
    error: "",
  };
  let loaded = false;
  const listeners = new Set<() => void>();
  function snapshot(reload = false) {
    // React asks on every render, so the drafts are only read again after a change.
    if (loaded && !reload) return state;
    loaded = true;
    try {
      if (!store) throw new Error("Local draft storage is unavailable.");
      const drafts = store.list();
      if (state.error || JSON.stringify(state.drafts) !== JSON.stringify(drafts))
        state = { drafts, error: "" };
    } catch (failure) {
      const error = failure instanceof Error ? failure.message : String(failure);
      if (state.error !== error) state = { ...state, error };
    }
    return state;
  }
  // Typing saves on every key, so only that draft is updated, without reading the others.
  function update({ frontendId, selection }: StoredDraft) {
    if (state.error) return false;
    const path = sessionPathKey(selection.sessionFile);
    const index = state.drafts.findIndex(
      (draft) =>
        draft.frontendId === frontendId && sessionPathKey(draft.selection.sessionFile) === path,
    );
    // Storage decides where a new draft is listed, so it needs a full read.
    if (index < 0) return !selection.draft;
    const drafts = selection.draft
      ? state.drafts.with(index, { frontendId, selection })
      : state.drafts.toSpliced(index, 1);
    state = { drafts, error: "" };
    return true;
  }
  function changed(saved?: StoredDraft) {
    const hadDrafts = state.drafts.length > 0;
    if (!saved || !update(saved)) snapshot(true);
    if (hadDrafts && !state.error && !state.drafts.length) focusAfterRemoval();
    listeners.forEach((listener) => listener());
  }
  const refresh = () => changed();
  function subscribe(listener: () => void) {
    listeners.add(listener);
    const unsubscribe = store?.subscribe(changed);
    window.addEventListener("storage", refresh);
    // Catch changes made between the first render and subscribing.
    refresh();
    return () => {
      listeners.delete(listener);
      unsubscribe?.();
      window.removeEventListener("storage", refresh);
    };
  }
  return { snapshot: () => snapshot(), subscribe, refresh };
}

export function LocalDraftRecovery() {
  const { store, coordinator, coordinationError } = useFrontendDrafts();
  const id = useId();
  const review = useMemo(
    () =>
      createDraftReview(store, () => {
        if (document.getElementById(id)?.contains(document.activeElement))
          document.getElementById("notifications-trigger")?.focus();
      }),
    [id, store],
  );
  const [target, setTarget] = useState<Target>();
  const [refreshGeneration, setRefreshGeneration] = useState(0);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [committing, setCommitting] = useState(false);
  const activeDelete = useRef<DeleteOperation | undefined>(undefined);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const keepFocus = useRetryFocus(
    () => reviewTrigger.current ?? document.getElementById("notifications-trigger"),
  );
  const { drafts, error } = useSyncExternalStore(
    review.subscribe,
    review.snapshot,
    review.snapshot,
  );

  function reload(button: HTMLElement) {
    keepFocus(button);
    const previous = review.snapshot().error;
    review.refresh();
    const next = review.snapshot();
    if (!next.error)
      announceForeground(
        next.drafts.length
          ? `Saved local drafts loaded: ${next.drafts.length}.`
          : "No saved local drafts.",
      );
    // The alert speaks a new error by itself, but not a repeated one.
    else if (next.error === previous)
      announceForeground(`Cannot refresh local drafts: ${next.error}`);
  }

  function reportDeleteError(failure: unknown) {
    const message = failure instanceof Error ? failure.message : String(failure);
    // The alert speaks a new error by itself, but not a repeated one.
    if (message === deleteError) announceForeground(`Cannot delete saved draft: ${message}`);
    setDeleteError(message);
  }

  function cancelDelete() {
    if (activeDelete.current?.committing) return;
    activeDelete.current?.abort?.abort();
    activeDelete.current?.control?.release();
    activeDelete.current = undefined;
    setDeleting(false);
    setTarget(undefined);
    setDeleteError("");
  }
  useEffect(
    () => () => {
      activeDelete.current?.abort?.abort();
      activeDelete.current?.control?.release();
      activeDelete.current = undefined;
    },
    [],
  );

  async function deleteDraft() {
    if (!target || !store || activeDelete.current) return;
    const operation: DeleteOperation = {};
    activeDelete.current = operation;
    setDeleting(true);
    try {
      if (target.kind === "local") {
        operation.control = pauseDeletionDraft(target.capture.selection.sessionFile);
        const current = await operation.control.settle();
        if (activeDelete.current !== operation) return;
        if (current && current.text !== target.capture.selection.draft)
          throw new Error("The draft editor changed. Refresh before deleting it.");
        operation.control.discardSaved(() => store.removeCaptured(target.capture));
      } else {
        if (!coordinator)
          throw new Error(coordinationError ?? "Draft coordination is unavailable.");
        operation.abort = new AbortController();
        const prepared = await coordinator.prepare(target.capture, operation.abort.signal);
        if (activeDelete.current !== operation) {
          prepared.cancel();
          return;
        }
        operation.committing = true;
        setCommitting(true);
        announceForeground("Finishing deletion...");
        await prepared.commit();
        if (activeDelete.current !== operation) return;
        review.refresh();
      }
      setTarget(undefined);
      setDeleteError("");
      toastForeground("Saved draft deleted.", "success");
    } catch (failure) {
      if (activeDelete.current === operation) reportDeleteError(failure);
    } finally {
      operation.control?.release();
      if (activeDelete.current === operation) {
        activeDelete.current = undefined;
        setDeleting(false);
        setCommitting(false);
      }
    }
  }

  return (
    <div id={id}>
      {error && <p role="alert">Cannot refresh local drafts: {error}</p>}
      {!drafts.length && error && (
        <Button type="button" onClick={(event) => reload(event.currentTarget)}>
          Retry local draft storage
        </Button>
      )}
      {!target && deleteError && <p role="alert">Cannot delete saved draft: {deleteError}</p>}
      {drafts.length > 0 && (
        <Collapsible onOpenChange={(open) => open && review.refresh()}>
          <CollapsibleTrigger
            ref={reviewTrigger}
            render={<Button type="button" variant="outline" />}
          >
            Review saved local drafts
          </CollapsibleTrigger>
          <CollapsibleContent>
            <p>
              These are saved copies for this backend. Refresh before copying text into a
              conversation; this does not restore attachments or send anything.
            </p>
            <Button
              type="button"
              onClick={(event) => {
                reload(event.currentTarget);
                setRefreshGeneration((value) => value + 1);
              }}
            >
              Refresh saved drafts
            </Button>
            <ul>
              {drafts.map(({ frontendId, selection }, index) => (
                <li key={JSON.stringify([frontendId, selection.sessionFile])}>
                  <Field>
                    <FieldLabel htmlFor={`${id}-${index}`}>
                      Draft {index + 1} in {folderName(selection.cwd)}
                    </FieldLabel>
                    <Textarea id={`${id}-${index}`} value={selection.draft} readOnly />
                  </Field>
                  <p>Session file: {selection.sessionFile}</p>
                  {store && !store.owns(frontendId) && coordinator ? (
                    <RemoteDraftDelete
                      key={refreshGeneration}
                      coordinator={coordinator}
                      owner={frontendId}
                      selection={selection}
                      index={index}
                      folder={folderName(selection.cwd)}
                      onSelect={(capture, button) => {
                        deleteTrigger.current = button;
                        setTarget({ kind: "remote", capture });
                        setDeleteError("");
                      }}
                    />
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={`Delete saved draft ${index + 1} in ${folderName(selection.cwd)}`}
                      onClick={(event) => {
                        try {
                          if (!store) throw new Error("Local draft storage is unavailable.");
                          deleteTrigger.current = event.currentTarget;
                          if (!store.owns(frontendId) && coordinationError)
                            throw new Error(coordinationError);
                          setTarget({
                            kind: "local",
                            capture: store.captureOwn(frontendId, selection),
                          });
                          setDeleteError("");
                        } catch (failure) {
                          reportDeleteError(failure);
                        }
                      }}
                    >
                      Delete saved draft
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
      <Dialog
        open={Boolean(target)}
        onOpenChange={(open) => {
          if (!open) cancelDelete();
        }}
      >
        <DialogContent
          showCloseButton={false}
          finalFocus={() =>
            deleteTrigger.current?.isConnected &&
            deleteTrigger.current.getAttribute("aria-disabled") !== "true"
              ? deleteTrigger.current
              : (reviewTrigger.current ?? document.getElementById("notifications-trigger"))
          }
        >
          <DialogHeader>
            <DialogTitle>Delete saved draft?</DialogTitle>
            <DialogDescription>
              This also clears its open editor, if present. Attachments are kept.
            </DialogDescription>
          </DialogHeader>
          {deleteError && <p role="alert">Cannot delete saved draft: {deleteError}</p>}
          {committing && <p>Finishing deletion...</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              aria-keyshortcuts="Alt+C"
              disabled={committing}
              onClick={cancelDelete}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void deleteDraft()}
            >
              Delete draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
