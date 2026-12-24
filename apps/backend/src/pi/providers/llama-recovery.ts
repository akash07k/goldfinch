import { randomUUID } from "node:crypto";
import type { LlamaRecoveryAction, LlamaRecoveryState } from "contracts";
import { waitForAbort } from "../wait-for-abort";
import type { HuggingFaceClient, LlamaClient, LlamaRouterModel } from "./builtin/llama";

type Connection = { client: LlamaClient; router: string; endpoint: string };
type Options = {
  connect: () => Promise<Connection>;
  connectHuggingFace: () => Promise<HuggingFaceClient>;
  refresh: (signal: AbortSignal) => Promise<void>;
  run: (operation: () => Promise<void>) => void;
  onOutcome?: (state: LlamaRecoveryState) => void;
};

function safeFailure(error: unknown) {
  if (error instanceof LlamaRecoveryError) return error.message;
  if (error instanceof Error) {
    if (error.message.startsWith("Could not reach llama.cpp server at "))
      return "Cannot reach the llama.cpp router. Check its address and that it is running.";
    if (error.message === "Server is not running in llama.cpp router mode")
      return "The llama.cpp server must run in router mode.";
    if (error.message === "llama.cpp returned an invalid model catalog")
      return "The llama.cpp router returned an invalid model catalog.";
  }
  return "Cannot contact the llama.cpp router. Check its setup and try again.";
}

export class LlamaRecoveryError extends Error {}

// Pi's loadAndWait throws these only when the router itself reports that loading failed.
const routerLoadFailure = (error: unknown) =>
  error instanceof Error &&
  /^Model (?:failed to load|exited with code -?\d+)$/u.exec(error.message)?.[0];

function modelsForDisplay(models: LlamaRouterModel[]): LlamaRecoveryState["models"] {
  return models.map((model) => {
    if (!model.id)
      throw new LlamaRecoveryError("The llama.cpp router returned an invalid model catalog.");
    const status = model.status.value;
    return {
      id: model.id,
      status:
        status === "unloaded" ||
        status === "loading" ||
        status === "loaded" ||
        status === "sleeping" ||
        status === "downloading"
          ? status
          : "unknown",
    };
  });
}

export function createLlamaRecovery({
  connect,
  connectHuggingFace,
  refresh,
  run,
  onOutcome,
}: Options) {
  let state: LlamaRecoveryState = { status: "idle", models: [] };
  let controller: AbortController | undefined;
  let listedEndpoint: string | undefined;
  let restoreEndpoint: string | undefined;
  let cancelRequested = false;

  function start(action: LlamaRecoveryAction) {
    if (action.type === "dismiss-restore") {
      if (
        !state.restoreModels?.length ||
        !["idle", "ready", "complete", "failed", "uncertain"].includes(state.status) ||
        JSON.stringify(action.modelIds) !== JSON.stringify(state.restoreModels)
      )
        throw new LlamaRecoveryError("There is no restoration to dismiss.");
      delete state.restoreModels;
      delete state.restoreResults;
      restoreEndpoint = undefined;
      return;
    }
    if (action.type === "cancel") {
      if (
        !["downloading", "loading", "restoring"].includes(state.status) ||
        !controller ||
        state.operationId !== action.operationId
      )
        throw new LlamaRecoveryError("The model operation is no longer available to cancel.");
      cancelRequested = true;
      state.status = "canceling";
      state.message = "Requesting model operation cancellation.";
      controller.abort();
      return;
    }
    const checkingUncertain = action.type === "list" && state.status === "uncertain";
    if (state.status === "uncertain" && action.type !== "list")
      throw new LlamaRecoveryError("Check the router before continuing.");
    if (
      action.type === "restore" &&
      (!state.restoreModels?.length ||
        JSON.stringify(action.modelIds) !== JSON.stringify(state.restoreModels))
    )
      throw new LlamaRecoveryError("The models available for restoration changed.");
    if (action.type === "search" && !action.query.trim())
      throw new LlamaRecoveryError("Enter a Hugging Face search.");
    if (
      action.type === "details" &&
      !state.searchResults?.some((model) => model.id === action.modelId)
    )
      throw new LlamaRecoveryError("Select a model from the current search results.");
    if (action.type === "download") {
      const details = state.details;
      if (
        !details ||
        details.id !== action.modelId ||
        (details.quantizations.length > 0
          ? !details.quantizations.some((item) => item.name === action.quantization)
          : action.quantization !== undefined)
      )
        throw new LlamaRecoveryError("Select an available model and quantization.");
      if (!listedEndpoint)
        throw new LlamaRecoveryError("Check the router model list before downloading.");
    }
    if (
      action.type === "load" &&
      (!["ready", "complete"].includes(state.status) ||
        !state.models.some((model) => model.id === action.modelId && model.status === "unloaded"))
    )
      throw new LlamaRecoveryError("Select an unloaded model from the current router list.");
    if (
      action.type === "unload" &&
      (!["ready", "complete"].includes(state.status) ||
        !state.models.some(
          (model) =>
            model.id === action.modelId &&
            (model.status === "loaded" || model.status === "sleeping"),
        ))
    )
      throw new LlamaRecoveryError(
        "Select a loaded or sleeping model from the current router list.",
      );

    const operationId = randomUUID();
    run(async () => {
      const abort = new AbortController();
      controller = abort;
      // Downloads and model loading have no time limit; Cancel stops waiting.
      const signal = ["download", "load", "restore"].includes(action.type)
        ? abort.signal
        : AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)]);
      let requested: "load" | "unload" | "download" | undefined;
      let completed: "loaded" | "unloaded" | "downloaded" | undefined;
      let cancelTarget: { connection: Connection; model: string } | undefined;
      const updateProgress = (progress: { ratio?: number }) => {
        if (!signal.aborted && progress.ratio !== undefined && Number.isFinite(progress.ratio))
          state.progress = Math.max(0, Math.min(1, progress.ratio));
      };
      try {
        if (action.type === "search" || action.type === "details") {
          const client = await waitForAbort(connectHuggingFace(), signal);
          signal.throwIfAborted();
          if (action.type === "search") {
            const results = await waitForAbort(client.search(action.query.trim(), signal), signal);
            state.searchResults = results.filter(
              (model) => model.id.trim().length > 0 && Number.isFinite(model.downloads),
            );
            state.message = "Hugging Face search complete.";
          } else {
            const details = await waitForAbort(client.details(action.modelId, signal), signal);
            if (details.id !== action.modelId)
              throw new LlamaRecoveryError("Hugging Face returned details for a different model.");
            state.details = details;
            state.message = "Hugging Face model details loaded.";
          }
          state.status = "complete";
          return;
        }
        const connection = await waitForAbort(connect(), signal);
        signal.throwIfAborted();
        state.router = connection.router;
        if (action.type === "list") {
          state.models = modelsForDisplay(
            await waitForAbort(connection.client.list({ signal }), signal),
          );
          listedEndpoint = connection.endpoint;
          state.status = "ready";
          state.message = checkingUncertain
            ? "Router model list updated. The earlier model operation may still be running."
            : "Router model list updated.";
        } else if (action.type === "refresh") {
          await refresh(signal);
          state.status = "complete";
          state.message = "Pi's llama.cpp model catalog was refreshed.";
        } else if (action.type === "restore") {
          if (connection.endpoint !== restoreEndpoint)
            throw new LlamaRecoveryError(
              "The router changed. Restore the original router before restoring models.",
            );
          const candidates = [...(state.restoreModels ?? [])];
          state.restoreResults = [];
          for (const [index, id] of candidates.entries()) {
            const current = await waitForAbort(connection.client.list({ signal }), signal);
            state.models = modelsForDisplay(current);
            const model = current.find((item) => item.id === id);
            if (model?.status.value === "loaded" || model?.status.value === "sleeping") {
              state.restoreResults.push({ id, status: "already-loaded" });
            } else if (model?.status.value === "unloaded") {
              try {
                requested = "load";
                cancelTarget = { connection, model: id };
                delete state.progress;
                const restored = await waitForAbort(
                  connection.client.loadAndWait(id, updateProgress, signal),
                  signal,
                );
                if (restored.status.value !== "loaded")
                  throw new Error("The router did not confirm restoration.");
                requested = undefined;
                cancelTarget = undefined;
                state.restoreResults.push({ id, status: "restored" });
                state.models = modelsForDisplay(
                  current.map((item) => (item.id === id ? restored : item)),
                );
              } catch (error) {
                state.restoreResults.push({
                  id,
                  status: routerLoadFailure(error) ? "failed" : "uncertain",
                });
                state.restoreResults.push(
                  ...candidates.slice(index + 1).map((next) => ({
                    id: next,
                    status: "not-attempted" as const,
                  })),
                );
                throw error;
              }
            } else {
              state.restoreResults.push({ id, status: "uncertain" });
              state.restoreResults.push(
                ...candidates.slice(index + 1).map((next) => ({
                  id: next,
                  status: "not-attempted" as const,
                })),
              );
              throw new LlamaRecoveryError(
                "A model cannot be restored from its current router state. Check the router.",
              );
            }
            state.restoreModels = candidates.slice(index + 1);
            if (model?.status.value === "unloaded") {
              try {
                await refresh(signal);
              } catch {
                state.restoreResults.push(
                  ...candidates.slice(index + 1).map((next) => ({
                    id: next,
                    status: "not-attempted" as const,
                  })),
                );
                throw new LlamaRecoveryError(
                  "A model was restored, but Pi's catalog refresh failed. Check and retry the refresh.",
                );
              }
            }
          }
          delete state.restoreModels;
          restoreEndpoint = undefined;
          state.status = "complete";
          state.message = "Previously loaded models were restored or were already loaded.";
        } else {
          if (connection.endpoint !== listedEndpoint)
            throw new LlamaRecoveryError(
              "The router changed. Update its model list before continuing.",
            );
          signal.throwIfAborted();
          if (action.type === "download") {
            const model = action.quantization
              ? `${action.modelId}:${action.quantization}`
              : action.modelId;
            if (!connection.client.downloadAndWait)
              throw new LlamaRecoveryError("Pi's llama.cpp download capability is unavailable.");
            const current = await waitForAbort(connection.client.list({ signal }), signal);
            if (current.some((item) => item.id === model))
              throw new LlamaRecoveryError(
                "The model is already in the router. Update the router model list before continuing.",
              );
            signal.throwIfAborted();
            cancelTarget = { connection, model };
            requested = "download";
            const models = await waitForAbort(
              connection.client.downloadAndWait(model, updateProgress, signal),
              signal,
            );
            const result = models.find((item) => item.id === model);
            if (
              !result ||
              result.status.failed ||
              !["unloaded", "loaded", "sleeping"].includes(result.status.value)
            )
              throw new LlamaRecoveryError("The router did not confirm the model download.");
            completed = "downloaded";
            state.models = modelsForDisplay(models);
          } else {
            if (action.type === "load") {
              const current = await waitForAbort(connection.client.list({ signal }), signal);
              const selected = current.find((model) => model.id === action.modelId);
              const loaded = current.filter(
                (model) =>
                  model.id !== action.modelId &&
                  (model.status.value === "loaded" || model.status.value === "sleeping"),
              );
              const listed = state.models
                .filter(
                  (model) =>
                    model.id !== action.modelId &&
                    (model.status === "loaded" || model.status === "sleeping"),
                )
                .map((model) => model.id)
                .sort();
              if (
                selected?.status.value !== "unloaded" ||
                JSON.stringify(loaded.map((model) => model.id).sort()) !== JSON.stringify(listed)
              )
                throw new LlamaRecoveryError(
                  "The router models changed. Update the model list before loading.",
                );
              if (loaded.length && !action.mode)
                throw new LlamaRecoveryError("Choose whether to keep or unload the loaded models.");
              if (
                action.mode &&
                JSON.stringify([...(action.loadedModels ?? [])].sort()) !== JSON.stringify(listed)
              )
                throw new LlamaRecoveryError(
                  "The loaded models changed. Update the model list and choose again.",
                );
              if (action.mode === "replace") {
                if (state.restoreModels?.length)
                  throw new LlamaRecoveryError(
                    "Restore or dismiss the previous model restoration before replacing models.",
                  );
                restoreEndpoint = connection.endpoint;
                for (const model of loaded) {
                  const before = await waitForAbort(connection.client.list({ signal }), signal);
                  const currentModel = before.find((item) => item.id === model.id);
                  if (
                    currentModel?.status.value !== "loaded" &&
                    currentModel?.status.value !== "sleeping"
                  )
                    throw new LlamaRecoveryError(
                      "The router models changed during replacement. Check the router.",
                    );
                  state.restoreModels = [...(state.restoreModels ?? []), model.id];
                  requested = "unload";
                  await waitForAbort(connection.client.unloadAndWait(model.id, signal), signal);
                  const after = await waitForAbort(connection.client.list({ signal }), signal);
                  if (after.find((item) => item.id === model.id)?.status.value !== "unloaded")
                    throw new LlamaRecoveryError("The router did not confirm model unloading.");
                  requested = undefined;
                  state.models = modelsForDisplay(after);
                  try {
                    await refresh(signal);
                  } catch {
                    throw new LlamaRecoveryError(
                      "A model was unloaded, but Pi's catalog refresh failed. Check and retry the refresh.",
                    );
                  }
                }
                const after = await waitForAbort(connection.client.list({ signal }), signal);
                if (
                  after.find((item) => item.id === action.modelId)?.status.value !== "unloaded" ||
                  after.some(
                    (item) => item.status.value === "loaded" || item.status.value === "sleeping",
                  )
                )
                  throw new LlamaRecoveryError(
                    "The router models changed during replacement. Check the router.",
                  );
              }
            }
            if (action.type === "unload") {
              const current = await waitForAbort(connection.client.list({ signal }), signal);
              const selected = current.find((model) => model.id === action.modelId);
              if (selected?.status.value !== "loaded" && selected?.status.value !== "sleeping")
                throw new LlamaRecoveryError(
                  "The model changed. Update the router model list before unloading.",
                );
            }
            requested = action.type;
            if (action.type === "load") {
              cancelTarget = { connection, model: action.modelId };
              const result = await waitForAbort(
                connection.client.loadAndWait(action.modelId, updateProgress, signal),
                signal,
              );
              if (result.status.value !== "loaded")
                throw new LlamaRecoveryError("The router did not confirm the model was loaded.");
              completed = "loaded";
              if (action.mode === "replace") {
                delete state.restoreModels;
                delete state.restoreResults;
                restoreEndpoint = undefined;
              }
              state.models = state.models.map((model) =>
                model.id === action.modelId ? { ...model, status: "loaded" } : model,
              );
            } else {
              await waitForAbort(connection.client.unloadAndWait(action.modelId, signal), signal);
              const current = await waitForAbort(connection.client.list({ signal }), signal);
              if (current.find((model) => model.id === action.modelId)?.status.value !== "unloaded")
                throw new LlamaRecoveryError("The router did not confirm the model was unloaded.");
              completed = "unloaded";
              state.models = modelsForDisplay(current);
            }
          }
          state.status = "refreshing";
          state.message = `Model ${completed}. Refreshing Pi's model catalog.`;
          await refresh(signal);
          state.status = "complete";
          state.message = `Model ${completed} and Pi's llama.cpp model catalog refreshed.`;
        }
      } catch (error) {
        if (completed) {
          state.status = "failed";
          state.message = `The model was ${completed}, but Pi's model catalog refresh did not complete. Check and retry the refresh.`;
        } else if (cancelTarget && cancelRequested) {
          let cancellationSent = false;
          try {
            const timeout = AbortSignal.timeout(15_000);
            await waitForAbort(
              cancelTarget.connection.client.unload(cancelTarget.model, timeout),
              timeout,
            );
            cancellationSent = true;
          } catch {
            // The router may still be processing the operation if cancellation fails.
          }
          state.status = "uncertain";
          state.message = cancellationSent
            ? "Cancellation was requested, but the model operation outcome is unknown. Check the router model list before retrying."
            : "Cannot confirm cancellation. The router may still be processing the model. Check its model list before retrying.";
        } else if (cancelRequested && !requested) {
          state.status = "failed";
          state.message = state.restoreModels?.length
            ? "Canceled before another router operation was requested. Previously unloaded models may need restoration."
            : "Canceled before a router model operation was requested.";
        } else if (requested === "load" && routerLoadFailure(error)) {
          state.status = "failed";
          state.message = `${routerLoadFailure(error)}. Check the router's log, then update the model list before trying again.`;
        } else if (requested) {
          state.status = "uncertain";
          const operation = requested;
          const ongoing =
            operation === "download"
              ? "downloading"
              : operation === "unload"
                ? "unloading"
                : "loading";
          state.message = `The ${operation} outcome is unknown. The router may still be ${ongoing} the model. Check its model list before retrying.`;
        } else if (checkingUncertain) {
          state.status = "uncertain";
          state.message =
            "Cannot check the router. The earlier model operation may still be running. Check the router before retrying.";
        } else if (
          (action.type === "search" || action.type === "details") &&
          !(error instanceof LlamaRecoveryError)
        ) {
          state.status = "failed";
          state.message =
            "Cannot read Hugging Face models. Check network access and backend credentials, then try again.";
        } else if (action.type === "refresh" && !(error instanceof LlamaRecoveryError)) {
          state.status = "failed";
          state.message = "Cannot refresh Pi's llama.cpp model catalog. Check the provider setup.";
        } else {
          state.status = "failed";
          state.message = safeFailure(error);
        }
      } finally {
        cancelRequested = false;
        if (controller === abort) controller = undefined;
        if (
          action.type !== "list" &&
          action.type !== "search" &&
          action.type !== "details" &&
          ["complete", "failed", "uncertain"].includes(state.status)
        )
          onOutcome?.(structuredClone(state));
      }
    });

    const {
      message: _message,
      modelId: _modelId,
      progress: _progress,
      operationId: _operationId,
      ...previous
    } = state;
    if (action.type === "search") {
      delete previous.searchResults;
      delete previous.details;
    } else if (action.type === "details") {
      delete previous.details;
    }
    state = {
      ...previous,
      status:
        action.type === "list"
          ? "listing"
          : action.type === "load"
            ? "loading"
            : action.type === "unload"
              ? "unloading"
              : action.type === "search"
                ? "searching"
                : action.type === "details"
                  ? "inspecting"
                  : action.type === "download"
                    ? "downloading"
                    : action.type === "restore"
                      ? "restoring"
                      : "refreshing",
      ...(action.type === "load" || action.type === "unload" || action.type === "download"
        ? { modelId: action.modelId }
        : {}),
      ...(action.type === "load" || action.type === "download" || action.type === "restore"
        ? { operationId }
        : {}),
    };
  }

  return {
    snapshot: () => structuredClone(state),
    start,
    close: () => controller?.abort(),
    fail() {
      state.status =
        state.status === "loading" ||
        state.status === "unloading" ||
        state.status === "downloading" ||
        state.status === "canceling" ||
        state.status === "restoring"
          ? "uncertain"
          : "failed";
      state.message =
        state.status === "uncertain"
          ? "The model operation outcome is unknown. Check the router before retrying."
          : "Cannot complete the llama.cpp model operation. Check the provider setup.";
    },
  };
}
