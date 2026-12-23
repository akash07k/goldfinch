import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from "react";
import type { ProviderEditorAction, ProviderEditorState } from "contracts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { HttpError } from "../../../platform/http";
import {
  isQuitDraftPaused,
  registerQuitDraft,
  subscribeQuitDraft,
} from "../../../platform/quit-draft";
import { loadProviderEditor, sendProviderEdit } from "../provider-api";
import { useLatestRead } from "../../use-latest-read";
import { useRetryFocus } from "../../use-retry-focus";
import { ProviderEditorModel } from "./provider-editor-model";
import { ProviderEditorModels, type DiscoveredModel } from "./provider-editor-models";
import { ProviderEditorProvider } from "./provider-editor-provider";
import { record } from "./provider-editor-values";

type View =
  | { kind: "overview" }
  | { kind: "provider"; id: string; definition?: Record<string, unknown> }
  | {
      kind: "model";
      target: "custom" | "override";
      id: string;
      definition?: Record<string, unknown>;
    }
  | { kind: "remove-provider" }
  | { kind: "remove-model"; target: "custom" | "override"; id: string };

export type ProviderEditorControl = {
  back: () => void;
  discardBefore: (action: () => Promise<boolean>) => void;
};

export type ProviderEditorStart = "overview" | "new-provider" | "remove-provider";

const savedMessages: Record<ProviderEditorAction["type"], string> = {
  "save-provider": "Provider saved.",
  "save-model": "Model saved.",
  "remove-provider": "Provider removed.",
  "remove-model": "Model removed.",
};

export function ProviderEditor({
  provider,
  storedCredential,
  blocked,
  changed,
  close,
  controlRef,
  start = "overview",
}: {
  provider: string;
  storedCredential: boolean;
  blocked: boolean;
  changed: (provider: string) => void;
  close: () => void;
  controlRef?: Ref<ProviderEditorControl>;
  start?: ProviderEditorStart;
}) {
  const [state, setState] = useState<ProviderEditorState>();
  const [view, setView] = useState<View>(() =>
    start === "new-provider" ? { kind: "provider", id: "" } : { kind: start },
  );
  const [discoveryGeneration, setDiscoveryGeneration] = useState(0);
  // Held here so the list survives opening a model form.
  const [discovered, setDiscovered] = useState<{ provider: string; models: DiscoveredModel[] }>();
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removeCredential, setRemoveCredential] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmingBusy, setConfirmingBusy] = useState(false);
  const quitPaused = useSyncExternalStore(subscribeQuitDraft, isQuitDraftPaused, isQuitDraftPaused);
  const dirtyRef = useRef(false);
  const alive = useRef(true);
  const pending = useRef(false);
  const { reading, isReading, start: startRead, invalidate: invalidateRead } = useLatestRead();
  const confirmingPending = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const editor = useRef<HTMLElement>(null);
  const opener = useRef<{ label: string | null; text: string | null } | null>(null);
  const confirmKeep = useRef<HTMLButtonElement>(null);
  const cancelRemoval = useRef<HTMLButtonElement>(null);
  const confirmId = useId();
  const removalId = useId();
  const returnFocus = useRef<HTMLElement | null>(null);
  const confirmAction = useRef<(() => Promise<boolean>) | null>(null);
  const loaded = Boolean(state);
  const keepFocus = useRetryFocus(() => heading.current ?? editor.current);

  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (
      document.hasFocus() &&
      (focused === document.body ||
        focused === editor.current?.closest('[role="dialog"]') ||
        !focused?.isConnected)
    )
      editor.current?.focus();
  }, []);

  useLayoutEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);
  useLayoutEffect(() => {
    const check = async () => {
      if (pending.current || confirmingPending.current || isReading())
        throw new Error("Wait for the provider configuration operation to finish before quitting.");
      if (dirtyRef.current)
        throw new Error("Save or discard the provider configuration draft before quitting.");
    };
    return registerQuitDraft({ prepare: check, settle: check });
  }, [isReading]);

  function stopReading() {
    if (isReading()) {
      invalidateRead();
      setBusy(false);
    }
  }

  function closeEditor() {
    stopReading();
    close();
  }

  function reportActionFailure() {
    if (!alive.current) return;
    const message = "Cannot complete the action. Your draft is retained.";
    setError(message);
    toastForeground(message, "error");
  }

  function discardBefore(action: () => Promise<boolean>) {
    if (isQuitDraftPaused()) return;
    if (pending.current) {
      announceForeground("Wait for the provider configuration operation to finish.");
      return;
    }
    stopReading();
    if (!dirty) {
      void action().catch(reportActionFailure);
      return;
    }
    returnFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    confirmAction.current = action;
    setConfirming(true);
  }

  function back() {
    if (isQuitDraftPaused()) return;
    if (pending.current) {
      announceForeground("Wait for the provider configuration operation to finish.");
      return;
    }
    if (view.kind === "overview") closeEditor();
    else
      discardBefore(async () => {
        overview();
        return true;
      });
  }

  useImperativeHandle(controlRef, () => ({ back, discardBefore }));

  async function discard() {
    if (isQuitDraftPaused() || confirmingPending.current || !confirmAction.current) return;
    confirmingPending.current = true;
    setConfirmingBusy(true);
    try {
      const completed = await confirmAction.current();
      if (completed) {
        returnFocus.current = null;
        setDirty(false);
      }
    } catch {
      reportActionFailure();
    } finally {
      confirmingPending.current = false;
      if (alive.current) {
        setConfirmingBusy(false);
        setConfirming(false);
      }
    }
  }

  async function load(afterSave = false, active = () => true) {
    try {
      const next = await loadProviderEditor();
      if (alive.current && active()) {
        setState(next);
        setStale(false);
        setError(afterSave && next.refreshError ? "The change was saved." : "");
        if (next.refreshError) {
          toastForeground(
            afterSave ? `The change was saved. ${next.refreshError}` : next.refreshError,
            "error",
          );
          return false;
        }
        return true;
      }
    } catch (reason) {
      if (!alive.current || !active()) return false;
      const detail =
        reason instanceof HttpError ? reason.message : "Cannot load provider configuration.";
      const message = afterSave
        ? `The change was saved. ${detail} Reload configuration before making further changes.`
        : detail;
      setStale(true);
      setError(message);
      toastForeground(message, "error");
    }
    return false;
  }

  async function reload() {
    if (isQuitDraftPaused() || pending.current || isReading() || blocked) return;
    const operation = startRead();
    setBusy(true);
    setDiscoveryGeneration((generation) => generation + 1);
    setDiscovered(undefined);
    const loaded = await load(false, operation.active);
    if (!operation.active()) return;
    operation.finish();
    if (alive.current) {
      setBusy(false);
      if (loaded) toastForeground("Provider configuration reloaded.", "success");
    }
  }

  useEffect(() => {
    alive.current = true;
    // oxlint-disable-next-line react/set-state-in-effect -- Loading updates state after the request settles.
    void load();
    return () => {
      alive.current = false;
    };
  }, []);

  function overviewOpener() {
    return [...(editor.current?.querySelectorAll("button") ?? [])].find(
      (button) =>
        opener.current &&
        button.getAttribute("aria-label") === opener.current.label &&
        button.textContent === opener.current.text &&
        !button.matches(':disabled, [aria-disabled="true"]'),
    );
  }

  useEffect(() => {
    if (
      loaded &&
      !confirming &&
      (view.kind === "overview" ||
        view.kind === "remove-provider" ||
        view.kind === "remove-model") &&
      document.hasFocus() &&
      (document.activeElement === document.body ||
        // The dialog takes focus when the focused control is removed.
        document.activeElement === editor.current?.closest('[role="dialog"]') ||
        editor.current?.contains(document.activeElement))
    ) {
      const target = view.kind === "overview" && overviewOpener();
      if (target) target.focus();
      else if (view.kind === "overview") heading.current?.focus();
      else cancelRemoval.current?.focus();
    }
  }, [view.kind, loaded, confirming]);

  async function save(action: ProviderEditorAction) {
    if (isQuitDraftPaused() || pending.current || isReading() || blocked || stale) return false;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await sendProviderEdit(action);
    } catch (reason) {
      if (alive.current) {
        const detail =
          reason instanceof HttpError &&
          (reason.code === "provider-editor-rejected" || reason.code === "provider-editor-conflict")
            ? reason.message
            : "Cannot save provider configuration. Check it and try again.";
        const message =
          reason instanceof HttpError && reason.code === "provider-editor-conflict"
            ? `${detail} Your draft is retained. Copy it if needed, then cancel and reload the configuration to review the external changes.`
            : detail;
        setError(message);
        toastForeground(message, "error");
      }
      pending.current = false;
      if (alive.current) setBusy(false);
      return false;
    }
    if (alive.current) {
      const reloaded = await load(true);
      if (alive.current) {
        if (action.type === "save-provider") setDiscovered(undefined);
        setDirty(false);
        setBusy(false);
        setView({ kind: "overview" });
        changed(action.provider);
        if (reloaded) announceForeground(savedMessages[action.type]);
      }
    }
    pending.current = false;
    return true;
  }

  const definitionValue = state?.config.providers[provider];
  const definition = record(definitionValue);
  const invalidDefinition = definitionValue !== undefined && !definition;
  const unavailable = busy || blocked || quitPaused;
  const editingUnavailable = unavailable || stale || Boolean(state?.refreshError);
  const knownModels =
    state?.models.filter((model) => model.provider === provider).map((model) => model.id) ?? [];
  function overview() {
    setDirty(false);
    setError("");
    setView({ kind: "overview" });
  }

  return (
    <section
      ref={editor}
      aria-label="Provider configuration editor"
      tabIndex={-1}
      onClickCapture={(event) => {
        if (view.kind !== "overview" || !(event.target instanceof Element)) return;
        const button = event.target.closest("button");
        if (button && event.currentTarget.contains(button))
          opener.current = { label: button.getAttribute("aria-label"), text: button.textContent };
      }}
    >
      {blocked && (
        <p>Provider editing is unavailable while an authentication operation is active.</p>
      )}
      {state?.refreshError && <p>{state.refreshError}</p>}
      {error && <p>{error}</p>}
      {!state && !error && <p>Loading provider configuration...</p>}
      {!state && error && (
        <>
          <Button
            type="button"
            variant="outline"
            disabled={unavailable}
            onClick={(event) => {
              keepFocus(event.currentTarget);
              void reload();
            }}
          >
            Retry
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={(busy && !reading) || quitPaused}
            onClick={closeEditor}
          >
            Back to provider setup
          </Button>
        </>
      )}
      {state && view.kind === "overview" && (
        <>
          <h3 ref={heading} tabIndex={-1}>
            Provider and model configuration
          </h3>
          <p>Changes affect Pi and other applications using its shared models.json file.</p>
          <p>
            Extensions can take precedence over provider URLs, keys, headers or model definitions.
            Their effective source may be unknown here; use a separate provider ID for an
            independent connection.
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={unavailable}
            onClick={() => void reload()}
          >
            Reload configuration
          </Button>
          <Button
            type="button"
            disabled={editingUnavailable}
            onClick={() => setView({ kind: "provider", id: "" })}
          >
            Add independent provider
          </Button>
          {provider && (
            <>
              <p>Selected provider: {provider}</p>
              {invalidDefinition ? (
                <p>The provider definition is invalid. Fix it in models.json before editing.</p>
              ) : (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={editingUnavailable}
                    onClick={() => setView({ kind: "provider", id: provider, definition })}
                  >
                    {definition ? "Edit provider definition" : "Add provider configuration"}
                  </Button>
                  <ProviderEditorModels
                    key={discoveryGeneration}
                    state={state}
                    provider={provider}
                    definition={definition}
                    busy={editingUnavailable}
                    discovered={discovered?.provider === provider ? discovered.models : undefined}
                    onDiscovered={(models) => setDiscovered(models && { provider, models })}
                    edit={(target, id, model) =>
                      setView({ kind: "model", target, id, definition: model })
                    }
                    remove={(target, id) => setView({ kind: "remove-model", target, id })}
                  />
                </>
              )}
              {definitionValue !== undefined && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={unavailable || stale}
                  onClick={() => {
                    setRemoveCredential(false);
                    setView({ kind: "remove-provider" });
                  }}
                >
                  Remove provider definition
                </Button>
              )}
            </>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={(busy && !reading) || quitPaused}
            onClick={closeEditor}
          >
            Back to provider setup
          </Button>
        </>
      )}
      {state && view.kind === "provider" && (
        <ProviderEditorProvider
          revision={state.revision}
          initialId={view.id}
          definition={view.definition}
          registeredProviders={state.registeredProviders}
          busy={editingUnavailable}
          saving={busy || quitPaused}
          save={save}
          cancel={back}
          onDirtyChange={setDirty}
        />
      )}
      {state && view.kind === "model" && (
        <ProviderEditorModel
          revision={state.revision}
          provider={provider}
          initialId={view.id}
          target={view.target}
          definition={view.definition}
          knownModels={knownModels}
          busy={editingUnavailable}
          saving={busy || quitPaused}
          save={save}
          cancel={back}
          onDirtyChange={setDirty}
        />
      )}
      {state && (view.kind === "remove-provider" || view.kind === "remove-model") && (
        <section aria-label="Confirm removal">
          <h3 id={`${removalId}-question`} ref={heading} tabIndex={-1}>
            Confirm removal
          </h3>
          {view.kind === "remove-provider" && definitionValue === undefined ? (
            <p id={`${removalId}-warning`}>
              This provider definition no longer exists. Reload the provider list.
            </p>
          ) : view.kind === "remove-provider" ? (
            <>
              <div id={`${removalId}-warning`}>
                <p>
                  Remove the {provider} definition, including its inline API key, headers, custom
                  models and overrides? A built-in or extension provider can remain available.
                </p>
                <p>
                  Environment variables remain unchanged. Removing a stored credential does not
                  revoke it remotely.
                </p>
              </div>
              {storedCredential && (
                <Field orientation="horizontal">
                  <input
                    id="remove-provider-credential"
                    type="checkbox"
                    checked={removeCredential}
                    disabled={busy || quitPaused}
                    onChange={(event) => setRemoveCredential(event.currentTarget.checked)}
                  />
                  <FieldLabel htmlFor="remove-provider-credential">
                    Also remove the separate stored credential
                  </FieldLabel>
                </Field>
              )}
            </>
          ) : (
            <p id={`${removalId}-warning`}>
              Remove the {view.target === "custom" ? "custom model definition" : "model override"}{" "}
              for {view.id}? A built-in or extension model can remain available.
            </p>
          )}
          <p id={`${removalId}-references`}>
            Saved defaults, scopes and conversations may still refer to it; you may need to select
            another model.
          </p>
          <Button
            type="button"
            variant="destructive"
            disabled={
              unavailable ||
              (view.kind === "remove-provider" && definitionValue === undefined) ||
              (view.kind === "remove-model" && Boolean(state.refreshError))
            }
            onClick={() =>
              void save(
                view.kind === "remove-provider"
                  ? {
                      type: "remove-provider",
                      revision: state.revision,
                      provider,
                      removeCredential,
                    }
                  : {
                      type: "remove-model",
                      revision: state.revision,
                      provider,
                      model: view.id,
                      target: view.target,
                    },
              )
            }
          >
            Confirm removal
          </Button>{" "}
          <Button
            ref={cancelRemoval}
            type="button"
            variant="outline"
            aria-keyshortcuts="Alt+C"
            aria-describedby={`${removalId}-question ${removalId}-warning ${removalId}-references`}
            disabled={unavailable}
            onClick={overview}
          >
            Cancel
          </Button>
        </section>
      )}
      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && !confirmingBusy && !quitPaused) setConfirming(false);
        }}
      >
        <DialogContent
          initialFocus={confirmKeep}
          finalFocus={() =>
            returnFocus.current?.isConnected
              ? returnFocus.current
              : view.kind === "overview"
                ? (overviewOpener() ?? heading.current ?? false)
                : false
          }
          showCloseButton={false}
        >
          <DialogTitle id={`${confirmId}-question`}>Discard the unsaved draft?</DialogTitle>
          <DialogDescription id={`${confirmId}-warning`}>
            Copy anything you want to keep before continuing.
          </DialogDescription>
          <Button
            ref={confirmKeep}
            type="button"
            aria-keyshortcuts="Alt+C"
            aria-describedby={`${confirmId}-question ${confirmId}-warning`}
            disabled={confirmingBusy || quitPaused}
            onClick={() => setConfirming(false)}
          >
            Keep editing
          </Button>
          <Button
            type="button"
            disabled={confirmingBusy || quitPaused}
            variant="destructive"
            onClick={() => void discard()}
          >
            Discard draft
          </Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
