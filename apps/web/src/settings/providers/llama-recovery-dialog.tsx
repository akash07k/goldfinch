import { useCallback, useEffect, useRef, useState } from "react";
import type { LlamaRecoveryAction, LlamaRecoveryState } from "contracts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { formatAttachmentSize } from "../../composer/attachments/attachment-size";
import { announceForeground } from "../../feedback/foreground-announcement";
import { HttpError } from "../../platform/http";
import { loadLlamaRecovery, sendLlamaRecovery } from "./llama-recovery-api";

function RecoveryContents() {
  const [state, setState] = useState<LlamaRecoveryState>();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [sending, setSending] = useState(false);
  const [unloadModel, setUnloadModel] = useState("");
  const [loadChoice, setLoadChoice] = useState<{ modelId: string; loadedModels: string[] }>();
  const [restoreChoice, setRestoreChoice] = useState<string[]>();
  const [query, setQuery] = useState("");
  const [searchModel, setSearchModel] = useState("");
  const [quantization, setQuantization] = useState("");
  const alive = useRef(true);
  const pending = useRef(false);
  const generation = useRef(0);
  const announced = useRef<string>(undefined);
  const modelAction = useRef<HTMLButtonElement>(null);
  // The cancel button disappears when its operation ends.
  const cancelOperation = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => {
      if (document.activeElement === node) modelAction.current?.focus();
    };
  }, []);
  const cancelUnload = useRef<HTMLButtonElement>(null);
  const cancelLoad = useRef<HTMLButtonElement>(null);
  const restoreAction = useRef<HTMLButtonElement>(null);
  const cancelRestore = useRef<HTMLButtonElement>(null);
  const restoreConfirmed = useRef(false);

  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    let reported = false;
    async function poll() {
      if (!pending.current) {
        const request = ++generation.current;
        try {
          const next = await loadLlamaRecovery();
          if (!stopped && request === generation.current) {
            setState(next);
            setError("");
            reported = false;
          }
        } catch {
          if (!stopped && request === generation.current) {
            const message = "Cannot read llama.cpp model status. Retrying.";
            setError(message);
            if (!reported) announceForeground(message);
            reported = true;
          }
        }
      }
      if (!stopped) timer = setTimeout(() => void poll(), 1000);
    }
    void poll();
    return () => {
      stopped = true;
      alive.current = false;
      clearTimeout(timer);
    };
  }, []);

  const status =
    state?.status === "listing"
      ? "Checking router models."
      : state?.status === "loading"
        ? "Loading model. Closing this dialog does not stop the router operation."
        : state?.status === "unloading"
          ? "Unloading model. Closing this dialog does not stop the router operation."
          : state?.status === "refreshing"
            ? (state.message ?? "Refreshing Pi's model catalog.")
            : state?.status === "searching"
              ? "Searching Hugging Face."
              : state?.status === "inspecting"
                ? "Loading Hugging Face model details."
                : state?.status === "downloading"
                  ? "Downloading model. Closing this dialog does not stop the router operation."
                  : state?.status === "restoring"
                    ? "Restoring previously loaded models."
                    : state?.message === "Hugging Face search complete." && state.searchResults
                      ? `Hugging Face search complete. ${
                          state.searchResults.length
                            ? `${state.searchResults.length} model${state.searchResults.length === 1 ? "" : "s"} found.`
                            : "No models found."
                        }`
                      : (state?.message ?? "");

  useEffect(() => {
    if (!state) return;
    const previous = announced.current;
    announced.current = status || (previous ?? "");
    // A result that finished while the dialog was closed is not announced on opening.
    const old = previous === undefined && ["idle", "ready", "complete"].includes(state.status);
    if (status && status !== previous && !old) announceForeground(status);
  }, [state, status]);

  async function act(action: LlamaRecoveryAction) {
    if (pending.current) return;
    pending.current = true;
    setSending(true);
    setActionError("");
    const request = ++generation.current;
    try {
      const next = await sendLlamaRecovery(action);
      if (alive.current && request === generation.current) {
        setState(next);
        setError("");
        if (action.type === "dismiss-restore") announceForeground("Restoration dismissed.");
      }
    } catch (failure) {
      if (alive.current && request === generation.current) {
        const message =
          failure instanceof HttpError && failure.code === "shutting-down"
            ? "Goldfinch is preparing to quit."
            : "Cannot start the operation. Wait for any provider operation or check the router list.";
        setActionError(message);
        announceForeground(message);
      }
    } finally {
      pending.current = false;
      if (alive.current) setSending(false);
    }
  }

  const busy =
    sending ||
    state?.status === "listing" ||
    state?.status === "loading" ||
    state?.status === "unloading" ||
    state?.status === "refreshing" ||
    state?.status === "searching" ||
    state?.status === "inspecting" ||
    state?.status === "downloading" ||
    state?.status === "canceling" ||
    state?.status === "restoring";
  const unavailable = !state || busy || Boolean(error);
  const model = state?.models.find((item) => item.id === selected);
  const restorable = state?.restoreModels ?? [];
  const canLoad =
    (state?.status === "ready" || state?.status === "complete") && model?.status === "unloaded";
  const canUnload =
    (state?.status === "ready" || state?.status === "complete") &&
    (model?.status === "loaded" || model?.status === "sleeping");
  const actionLabel =
    model?.status === "unloaded"
      ? "Load selected model"
      : model?.status === "loaded" || model?.status === "sleeping"
        ? "Unload selected model"
        : "Load or unload selected model";
  const canRefresh =
    Boolean(state?.router) &&
    (state?.status === "ready" || state?.status === "complete" || state?.status === "failed");

  return (
    <div className="flex flex-col gap-3">
      <p>The router may unload other models according to its own resource policy.</p>
      <p>
        Quitting during an operation may stop Goldfinch from observing it without stopping the
        router. After restarting, check the router before retrying.
      </p>
      {state?.router && <p>Router: {state.router}</p>}
      {error && <p>{error}</p>}
      {actionError && <p>{actionError}</p>}
      {status && <p>{status}</p>}
      {(state?.status === "downloading" ||
        state?.status === "loading" ||
        state?.status === "restoring") && (
        <div data-action-shortcuts>
          <progress
            aria-label={
              state.status === "downloading" ? "Download progress" : "Model load progress"
            }
            max={1}
            value={state.progress}
          />
          {state.progress !== undefined && <span> {Math.round(state.progress * 100)}%</span>}
          <Button
            ref={cancelOperation}
            type="button"
            variant="outline"
            aria-keyshortcuts="Alt+C"
            disabled={sending || !state.operationId}
            onClick={() => {
              if (!state.operationId) return;
              modelAction.current?.focus();
              void act({ type: "cancel", operationId: state.operationId });
            }}
          >
            {state.status === "downloading"
              ? "Cancel download"
              : state.status === "restoring"
                ? "Cancel restoration"
                : "Cancel load"}
          </Button>
        </div>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={!state || busy}
        onClick={() => void act({ type: "list" })}
      >
        Check router models
      </Button>
      {state?.models.length ? (
        <Field>
          <FieldLabel htmlFor="llama-recovery-model">Router model</FieldLabel>
          <NativeSelect
            id="llama-recovery-model"
            value={model ? selected : ""}
            onChange={(event) => setSelected(event.currentTarget.value)}
          >
            <option value="">Choose a model</option>
            {state.models.map((item) => (
              <option key={item.id} value={item.id}>
                {item.id} ({item.status})
              </option>
            ))}
          </NativeSelect>
        </Field>
      ) : (
        state?.status === "ready" && <p>The router returned no models.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          ref={modelAction}
          type="button"
          disabled={unavailable || (!canLoad && !canUnload)}
          onClick={() => {
            if (canUnload) setUnloadModel(selected);
            else if (canLoad) {
              const loadedModels = (state?.models ?? [])
                .filter(
                  (item) =>
                    item.id !== selected &&
                    (item.status === "loaded" || item.status === "sleeping"),
                )
                .map((item) => item.id);
              if (loadedModels.length) setLoadChoice({ modelId: selected, loadedModels });
              else void act({ type: "load", modelId: selected });
            }
          }}
        >
          {actionLabel}
        </Button>
        <Dialog
          open={Boolean(unloadModel)}
          onOpenChange={(open) => {
            if (!open) setUnloadModel("");
          }}
        >
          <DialogContent
            initialFocus={cancelUnload}
            finalFocus={modelAction}
            showCloseButton={false}
          >
            <DialogHeader>
              <DialogTitle>Unload {unloadModel}?</DialogTitle>
              <DialogDescription>
                Conversations using this model may be interrupted.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                ref={cancelUnload}
                type="button"
                variant="outline"
                aria-keyshortcuts="Alt+C"
                onClick={() => setUnloadModel("")}
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => {
                  const modelId = unloadModel;
                  setUnloadModel("");
                  void act({ type: "unload", modelId });
                }}
              >
                Confirm unload
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Dialog
          open={Boolean(loadChoice)}
          onOpenChange={(open) => !open && setLoadChoice(undefined)}
        >
          <DialogContent initialFocus={cancelLoad} finalFocus={modelAction} showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>Other models are loaded</DialogTitle>
              <DialogDescription>
                Unloading models may interrupt conversations. Keeping them loaded may still be
                subject to the router&apos;s resource policy.
              </DialogDescription>
            </DialogHeader>
            <p>{loadChoice?.loadedModels.join(", ")}</p>
            <DialogFooter>
              <Button
                ref={cancelLoad}
                type="button"
                variant="outline"
                aria-keyshortcuts="Alt+C"
                onClick={() => setLoadChoice(undefined)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (!loadChoice) return;
                  void act({ type: "load", ...loadChoice, mode: "keep" });
                  setLoadChoice(undefined);
                }}
              >
                Keep loaded and load
              </Button>
              <Button
                type="button"
                onClick={() => {
                  if (!loadChoice) return;
                  void act({ type: "load", ...loadChoice, mode: "replace" });
                  setLoadChoice(undefined);
                }}
              >
                Unload all and load
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Button
          type="button"
          variant="outline"
          disabled={unavailable || !canRefresh}
          onClick={() => void act({ type: "refresh" })}
        >
          Refresh Pi catalog
        </Button>
      </div>
      {restorable.length ? (
        <div className="flex flex-col gap-2">
          <p>Previously loaded models may need restoration: {restorable.join(", ")}.</p>
          {state?.status === "uncertain" && <p>Check the router before restoring models.</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              ref={restoreAction}
              type="button"
              disabled={unavailable || state?.status === "uncertain"}
              onClick={() => {
                restoreConfirmed.current = false;
                setRestoreChoice([...restorable]);
              }}
            >
              Restore previously loaded models
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={unavailable}
              onClick={() => {
                modelAction.current?.focus();
                void act({ type: "dismiss-restore", modelIds: restorable });
              }}
            >
              Do not restore
            </Button>
          </div>
        </div>
      ) : null}
      <Dialog
        open={Boolean(restoreChoice)}
        onOpenChange={(open) => !open && setRestoreChoice(undefined)}
      >
        <DialogContent
          initialFocus={cancelRestore}
          finalFocus={() =>
            restoreConfirmed.current
              ? modelAction.current
              : (restoreAction.current ?? modelAction.current)
          }
          showCloseButton={false}
        >
          <DialogHeader>
            <DialogTitle>Restore previously loaded models?</DialogTitle>
            <DialogDescription>
              Loading these models may affect other conversations or router resources.
            </DialogDescription>
          </DialogHeader>
          <p>{restoreChoice?.join(", ")}</p>
          <DialogFooter>
            <Button
              ref={cancelRestore}
              type="button"
              variant="outline"
              aria-keyshortcuts="Alt+C"
              onClick={() => setRestoreChoice(undefined)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              aria-keyshortcuts="Alt+S"
              onClick={() => {
                if (!restoreChoice) return;
                restoreConfirmed.current = true;
                void act({ type: "restore", modelIds: restoreChoice });
                setRestoreChoice(undefined);
              }}
            >
              Confirm restoration
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {state?.restoreResults?.length ? (
        <div>
          <p>Restoration results:</p>
          <ul>
            {state.restoreResults.map((item) => (
              <li key={item.id}>
                {item.id}: {item.status.replaceAll("-", " ")}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <h3>Find models on Hugging Face</h3>
      <p>
        Search uses credentials on the backend. For gated models, the llama.cpp router also needs
        access and any required model approval.
      </p>
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!unavailable && query.trim()) void act({ type: "search", query: query.trim() });
        }}
      >
        <Field>
          <FieldLabel htmlFor="llama-search">Search Hugging Face</FieldLabel>
          <Input
            id="llama-search"
            value={query}
            maxLength={200}
            disabled={!state || state.status === "uncertain"}
            // Disabling natively while busy would drop focus on every search.
            readOnly={unavailable}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </Field>
        <Button
          type="submit"
          variant="outline"
          disabled={unavailable || state?.status === "uncertain" || !query.trim()}
        >
          Search models
        </Button>
      </form>
      {state?.searchResults && (
        <>
          {state.searchResults.length ? (
            <Field>
              <FieldLabel htmlFor="llama-search-model">Search result</FieldLabel>
              <NativeSelect
                id="llama-search-model"
                value={
                  state.searchResults.some((model) => model.id === searchModel) ? searchModel : ""
                }
                onChange={(event) => setSearchModel(event.currentTarget.value)}
              >
                <option value="">Choose a model</option>
                {state.searchResults.map((model) => (
                  <option key={model.id} value={model.id}>
                    {model.id} ({model.downloads} downloads)
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : (
            <p>No models found.</p>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={
              unavailable ||
              state.status === "uncertain" ||
              !state.searchResults.some((model) => model.id === searchModel)
            }
            onClick={() => void act({ type: "details", modelId: searchModel })}
          >
            Inspect selected model
          </Button>
        </>
      )}
      {state?.details?.id === searchModel && (
        <div>
          <p>
            {state.details.gated
              ? "This model is gated. Access approval and credentials may be required."
              : "This model is not marked as gated."}
          </p>
          {state.details.quantizations.length ? (
            <Field>
              <FieldLabel htmlFor="llama-quantization">Quantization</FieldLabel>
              <NativeSelect
                id="llama-quantization"
                value={
                  state.details.quantizations.some((item) => item.name === quantization)
                    ? quantization
                    : ""
                }
                onChange={(event) => setQuantization(event.currentTarget.value)}
              >
                <option value="">Choose a quantization</option>
                {state.details.quantizations.map((item) => (
                  <option key={item.name} value={item.name}>
                    {item.name}
                    {item.size === undefined ? "" : ` (${formatAttachmentSize(item.size)})`}
                  </option>
                ))}
              </NativeSelect>
            </Field>
          ) : (
            <p>No quantizations found. Pi will download the selected repository.</p>
          )}
          {!state.router && <p>Check router models before downloading.</p>}
          <Button
            type="button"
            disabled={
              unavailable ||
              state.status === "uncertain" ||
              !state.router ||
              (state.details.quantizations.length > 0 &&
                !state.details.quantizations.some((item) => item.name === quantization))
            }
            onClick={() =>
              void act({
                type: "download",
                modelId: searchModel,
                ...(state.details?.quantizations.length ? { quantization } : {}),
              })
            }
          >
            Download selected model
          </Button>
        </div>
      )}
    </div>
  );
}

export function LlamaRecoveryDialog({ disabled = false }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button type="button" variant="outline" disabled={disabled} />}>
        Manage llama.cpp models
      </DialogTrigger>
      <DialogContent
        initialFocus={title}
        showCloseButton={false}
        className="max-h-[calc(100vh-2rem)] overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Manage llama.cpp models
          </DialogTitle>
          <DialogDescription>
            Check the configured router, then choose whether to load or unload a model.
          </DialogDescription>
        </DialogHeader>
        {open && <RecoveryContents />}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
