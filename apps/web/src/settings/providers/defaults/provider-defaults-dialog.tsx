import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ProviderDefaultsFields } from "./provider-defaults-fields";
import { ProviderDefaultsSummary } from "./provider-defaults-summary";
import { useProviderDefaults } from "./use-provider-defaults";
import { useRetryFocus } from "../../use-retry-focus";

export function ProviderDefaultsDialog({
  sessionId,
  available,
  desktopAvailable,
}: {
  sessionId?: string;
  available: boolean;
  desktopAvailable: boolean;
}) {
  const defaults = useProviderDefaults(sessionId, available);
  const {
    open,
    state,
    draft,
    folder,
    busy,
    writing,
    requested,
    error,
    notice,
    needsReload,
    confirm,
    dirty,
    setDraft,
    setConfirm,
    openDialog,
    select,
    chooseFolder,
    change,
    close,
    revert,
    reload,
    discard,
    retry,
    globalOnly,
  } = defaults;
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const confirmation = useRef<HTMLHeadingElement>(null);
  const wasConfirming = useRef(false);
  const confirmationOpener = useRef<HTMLElement>(null);
  const keepFocus = useRetryFocus(() => title.current);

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

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        disabled={!available}
        onClick={openDialog}
      >
        Edit default model
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !writing) {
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
              Default provider and model
            </DialogTitle>
            <DialogDescription>
              Defaults are shared with Pi and affect future conversations, not the current
              conversation or request.
            </DialogDescription>
          </DialogHeader>
          {confirm ? (
            <>
              <h3 ref={confirmation} tabIndex={-1}>
                {confirm === "scope"
                  ? "Update the enabled-model scope?"
                  : confirm === "unknown"
                    ? "Save without checking the scope?"
                    : confirm === "clear"
                      ? "Clear the saved default?"
                      : "Discard the unsaved draft?"}
              </h3>
              <p>
                {confirm === "scope"
                  ? "The selected model is outside the relevant scope. Updating a project scope copies any inherited global patterns and adds this model; the global scope remains unchanged."
                  : confirm === "unknown"
                    ? "The model or its scope could not be checked using the available conversation and Pi settings. The saved default may not be used. Open a matching project conversation and reload to check its models. If enabledModels is invalid, repair it in Pi settings."
                    : confirm === "clear"
                      ? `This removes the provider and model from ${state?.target.scope} settings. Project defaults inherit global settings; a cleared global default uses Pi's automatic selection unless another scope applies.${dirty ? " Your unsaved draft will be discarded." : ""}`
                      : "Copy anything you want to keep before continuing."}
              </p>
              <DialogFooter>
                <Button
                  type="button"
                  aria-keyshortcuts="Alt+C"
                  disabled={busy}
                  onClick={() => setConfirm(undefined)}
                >
                  Cancel
                </Button>
                {confirm === "scope" && (
                  <Button
                    type="button"
                    disabled={busy || !available}
                    onClick={() => void change(draft, "include")}
                  >
                    Update scope and save
                  </Button>
                )}
                {(confirm === "scope" || confirm === "unknown") && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || !available}
                    onClick={() => void change(draft, "keep")}
                  >
                    Save without changing scope
                  </Button>
                )}
                {confirm === "clear" && (
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={busy || !available}
                    onClick={() => void change(null, "keep")}
                  >
                    Clear default
                  </Button>
                )}
                {(confirm === "close" || confirm === "reload") && (
                  <Button type="button" variant="destructive" disabled={busy} onClick={discard}>
                    Discard draft
                  </Button>
                )}
              </DialogFooter>
            </>
          ) : null}
          <div hidden={Boolean(confirm)} className={confirm ? "hidden" : "grid gap-4"}>
            <p>
              Global changes also affect other applications using Pi's settings. Creating project
              settings may cause Pi to request trust later.
            </p>
            {error && <p>{error}</p>}
            {notice && <p>{notice}</p>}
            {!available && <p>Reconnect before changing defaults. Your draft is retained.</p>}
            {!state && (!error || busy) && <p>Loading defaults...</p>}
            {!state && error && (
              <>
                <Button
                  type="button"
                  disabled={busy || !available}
                  onClick={(event) => {
                    keepFocus(event.currentTarget);
                    retry();
                  }}
                >
                  Retry
                </Button>
                {sessionId && (
                  <Button
                    type="button"
                    disabled={busy || !available}
                    onClick={(event) => {
                      keepFocus(event.currentTarget);
                      globalOnly();
                    }}
                  >
                    Edit global defaults without project context
                  </Button>
                )}
              </>
            )}
            {state && (
              <>
                {sessionId && state.target.scope === "global" && !state.projectCwd && (
                  <p>
                    Project settings were not checked; project overrides may affect this default.
                  </p>
                )}
                <ProviderDefaultsSummary state={state} />
                <ProviderDefaultsFields
                  state={state}
                  sessionId={sessionId}
                  folder={folder}
                  draft={draft}
                  disabled={busy || !available}
                  scopeDisabled={writing || !available}
                  requested={requested}
                  desktopAvailable={desktopAvailable}
                  dirty={dirty}
                  needsReload={needsReload}
                  onMode={select}
                  onChooseFolder={(path) => {
                    // A folder whose defaults fail to load removes the fields.
                    if (document.activeElement instanceof HTMLElement)
                      keepFocus(document.activeElement);
                    void chooseFolder(path);
                  }}
                  onDraft={setDraft}
                  onSave={() => void change(draft, "ask")}
                  onClear={() => setConfirm("clear")}
                  onRevert={revert}
                  onReload={reload}
                />
              </>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={writing} onClick={close}>
                Close defaults
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
