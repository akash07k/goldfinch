import { randomUUID } from "node:crypto";
import { CredentialSynchronizationError, type ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { LlamaRecoveryState } from "contracts";
import { loadBundledHuggingFace, loadBundledLlamaClient } from "./builtin/llama";
import { createLlamaRecovery, LlamaRecoveryError } from "./llama-recovery";
import { waitForAbort } from "../wait-for-abort";
import { piOffline } from "../offline";

type Interaction = Parameters<ModelRuntime["login"]>[2];
type PiPrompt = Parameters<Interaction["prompt"]>[0];
type Notice = Parameters<Interaction["notify"]>[0];
type Prompt<T = PiPrompt> = T extends PiPrompt
  ? Omit<T, "signal"> & { id: string; required?: boolean }
  : never;
type Method = Parameters<ModelRuntime["login"]>[1];
type Flow = {
  id: string;
  provider: string;
  operation: Method | "logout";
  status: "working" | "complete" | "failed" | "canceled";
  prompt?: Prompt;
  notices: Notice[];
  message?: string;
};

export class ProviderOperationBusyError extends Error {
  constructor() {
    super("A provider operation is already in progress.");
  }
}

export class ProviderEditRefreshError extends Error {
  constructor() {
    super("The provider configuration was saved, but model refresh failed.");
  }
}

function failureMessage(provider: string, error: unknown) {
  if (provider === "llama.cpp" && error instanceof Error) {
    if (error.message.startsWith("Could not reach llama.cpp server at "))
      return "Cannot reach the llama.cpp router. Check its address and that it is running.";
    if (error.message === "Server URL must use http or https")
      return "The llama.cpp server URL must use http or https.";
    if (error.message === "Server is not running in llama.cpp router mode")
      return "The llama.cpp server must run in router mode.";
    if (error.message === "llama.cpp returned an invalid model catalog")
      return "The llama.cpp router returned an invalid model catalog.";
  }
  if (typeof error === "object" && error !== null && "code" in error) {
    if (error.code === "ERR_INVALID_URL")
      return "The server address is not a valid URL. Include http:// or https://.";
    if (error.code === "EACCES" || error.code === "EPERM")
      return "Access denied. Check system permissions and try again.";
    if (error.code === "ENOSPC") return "Not enough disk space. Free space and try again.";
  }
  return "Provider setup failed. Check the provider settings and try again.";
}

// Some providers send a second link with the device code already filled in. Open that one.
function preferFilledLink(notice: Notice): Notice {
  if (notice.type !== "device_code") return notice;
  const { verificationUriComplete, ...rest } = notice;
  return { ...rest, verificationUri: verificationUriComplete ?? rest.verificationUri };
}

export function createProviderSetup(
  runtime: ModelRuntime,
  refreshSessions: (provider?: string, signal?: AbortSignal) => Promise<void>,
  onChange: () => void,
  getDeviceId: () => string,
  settleDeviceId: () => Promise<void>,
  refreshBuiltins: () => Promise<void> = async () => {},
  onOutcome: (outcome: Readonly<Flow>) => void = () => {},
  onLlamaOutcome: (outcome: LlamaRecoveryState) => void = () => {},
) {
  let state: Flow | undefined;
  let controller: AbortController | undefined;
  let operation: Promise<void> | undefined;
  let pending: { id: string; finish: (value?: string) => void } | undefined;
  let closed = false;
  let refreshing: Promise<void> | undefined;
  let llamaCatalogRefresh: Promise<void> | undefined;
  let llamaRefreshing = false;
  let refreshRequested:
    | { completed: Promise<boolean>; finish: (success: boolean) => void }
    | undefined;
  let refreshFailed = false;
  let editing: Promise<void> | undefined;

  async function llamaConnection() {
    if (piOffline())
      throw new LlamaRecoveryError(
        "Pi is offline. Disable PI_OFFLINE before contacting the router.",
      );
    if (!runtime.getRegisteredNativeProvider("llama.cpp"))
      throw new LlamaRecoveryError(
        "The llama.cpp provider is unavailable. Enable it in Pi settings.",
      );
    const auth = await runtime.getAuth("llama.cpp");
    const endpoint = auth?.env?.LLAMA_BASE_URL?.trim();
    if (!endpoint) throw new LlamaRecoveryError("The llama.cpp server URL is not configured.");
    let url: URL;
    try {
      url = new URL(endpoint);
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Invalid URL");
    } catch {
      throw new LlamaRecoveryError(
        "The llama.cpp server URL must be a valid HTTP or HTTPS address.",
      );
    }
    let Client: Awaited<ReturnType<typeof loadBundledLlamaClient>>;
    try {
      Client = await loadBundledLlamaClient();
    } catch {
      throw new LlamaRecoveryError(
        "Cannot load Pi's built-in llama.cpp client. Check Goldfinch's installation and compatibility.",
      );
    }
    return { client: new Client(endpoint, auth?.auth.apiKey), router: url.origin, endpoint };
  }

  async function refreshLlamaNow(signal?: AbortSignal) {
    const timeout = AbortSignal.timeout(15_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    combined.throwIfAborted();
    if (piOffline() || !runtime.getRegisteredNativeProvider("llama.cpp"))
      throw new Error("The llama.cpp provider is unavailable or Pi is offline.");
    const auth = await waitForAbort(runtime.getAuth("llama.cpp"), combined);
    combined.throwIfAborted();
    if (!auth?.env?.LLAMA_BASE_URL?.trim())
      throw new Error("The llama.cpp server URL is not configured.");
    const pending = runtime.refresh({
      providers: ["llama.cpp"],
      allowNetwork: true,
      force: true,
      signal: combined,
    });
    // Keep provider operations serialized if Pi finishes after the caller times out.
    const draining = pending.then(
      () => {},
      () => {},
    );
    llamaCatalogRefresh = draining;
    void draining.then(() => {
      if (llamaCatalogRefresh === draining) llamaCatalogRefresh = undefined;
    });
    const result = await waitForAbort(pending, combined);
    if (combined.aborted || result.aborted || result.errors.size)
      throw new Error("Cannot refresh the llama.cpp model catalog.");
    await waitForAbort(refreshSessions("llama.cpp", combined), combined);
  }

  const llamaRecovery = createLlamaRecovery({
    connect: llamaConnection,
    async connectHuggingFace() {
      if (piOffline())
        throw new LlamaRecoveryError(
          "Pi is offline. Disable PI_OFFLINE before searching Hugging Face.",
        );
      let helpers: Awaited<ReturnType<typeof loadBundledHuggingFace>>;
      try {
        helpers = await loadBundledHuggingFace();
      } catch {
        throw new LlamaRecoveryError(
          "Cannot load Pi's built-in Hugging Face client. Check Goldfinch's installation and compatibility.",
        );
      }
      return new helpers.Client(await helpers.findToken());
    },
    refresh: refreshLlamaNow,
    onOutcome: onLlamaOutcome,
    run(operation) {
      if (closed) throw new Error("Provider setup is closed.");
      if (state?.status === "working" || refreshing || llamaCatalogRefresh || editing)
        throw new ProviderOperationBusyError();
      const current = Promise.resolve().then(async () => {
        if (!closed) await operation();
      });
      refreshing = current;
      llamaRefreshing = true;
      const finish = () => {
        if (refreshing === current) refreshing = undefined;
        llamaRefreshing = false;
      };
      void current.then(finish, () => {
        llamaRecovery.fail();
        finish();
      });
    },
  });

  async function refreshNow() {
    await refreshBuiltins();
    const result = await runtime.refresh({ allowNetwork: false });
    if (result.aborted || result.errors.size || runtime.getError())
      throw new Error("Cannot refresh Pi provider configuration.");
  }

  async function refreshAll() {
    try {
      await refreshNow();
      await refreshSessions();
      refreshFailed = false;
    } catch (error) {
      refreshFailed = true;
      throw error;
    }
  }

  function providers() {
    return runtime.getProviders().map((provider) => ({
      id: provider.id,
      name: provider.name,
      status: runtime.getProviderAuthStatus(provider.id),
      methods: [
        ...(provider.auth.apiKey?.login
          ? [{ type: "api_key" as const, name: provider.auth.apiKey.name }]
          : []),
        ...(provider.auth.oauth
          ? [
              {
                type: "oauth" as const,
                name: provider.auth.oauth.loginLabel ?? provider.auth.oauth.name,
              },
            ]
          : []),
      ],
    }));
  }

  function ask(prompt: PiPrompt, signal: AbortSignal): Promise<string> {
    if (!state || pending) throw new Error("Provider setup cannot accept another prompt.");
    const combined = prompt.signal ? AbortSignal.any([signal, prompt.signal]) : signal;
    combined.throwIfAborted();
    // Pi's `default` on a select prompt is an optional hint that the state contract doesn't
    // carry. Forwarding it makes every provider state read fail validation.
    const { signal: _signal, ...details } = prompt;
    if ("default" in details) delete details.default;
    const id = randomUUID();
    // Pi prompts do not carry required metadata; its bundled llama.cpp key is optional.
    const required =
      state.operation === "api_key" &&
      prompt.type === "secret" &&
      !(state.provider === "llama.cpp" && prompt.message === "API key (optional)");
    state.prompt =
      details.type === "select"
        ? { type: details.type, message: details.message, options: details.options, id }
        : { ...details, id, ...(required ? { required: true } : {}) };
    return new Promise((resolve, reject) => {
      function finish(value?: string) {
        if (pending?.id !== id) return;
        pending = undefined;
        combined.removeEventListener("abort", cancelPrompt);
        if (state) delete state.prompt;
        onChange();
        if (value === undefined) reject(new DOMException("Provider prompt canceled", "AbortError"));
        else resolve(value);
      }
      function cancelPrompt() {
        finish();
      }
      pending = { id, finish };
      combined.addEventListener("abort", cancelPrompt, { once: true });
      onChange();
    });
  }

  function begin(provider: string, method: Method | "logout", storedUnregistered = false) {
    if (closed) throw new Error("Provider setup is closed.");
    if (state?.status === "working" || refreshing || llamaCatalogRefresh || editing)
      throw new ProviderOperationBusyError();
    const selected = providers().find((item) => item.id === provider);
    if (
      (!selected && (method !== "logout" || !storedUnregistered)) ||
      (selected && method !== "logout" && !selected.methods.some((item) => item.type === method))
    )
      throw new Error("The requested provider operation is not supported.");
    const id = randomUUID();
    const current: Flow = { id, provider, operation: method, status: "working", notices: [] };
    const abort = new AbortController();
    state = current;
    controller = abort;
    onChange();
    operation = Promise.resolve().then(async () => {
      let changedCredential = false;
      try {
        if (method === "logout") {
          await runtime.logout(provider, { signal: abort.signal });
        } else {
          await runtime.login(
            provider,
            method,
            {
              signal: abort.signal,
              prompt: (request) => ask(request, abort.signal),
              notify: (notice) => {
                current.notices.push(preferFilledLink(notice));
                onChange();
              },
            },
            { getDeviceId, agentName: "Goldfinch" },
          );
        }
        changedCredential = true;
        let providerRefreshFailed = false;
        try {
          const result = await runtime.refresh({
            providers: [provider],
            signal: AbortSignal.timeout(15_000),
          });
          providerRefreshFailed = result.aborted || result.errors.size > 0;
        } catch {
          providerRefreshFailed = true;
        }
        await refreshSessions(provider);
        if (providerRefreshFailed) {
          current.status = "failed";
          current.message =
            "The credentials changed, but the provider model catalog could not be refreshed.";
        } else {
          current.status = "complete";
        }
      } catch (error) {
        if (error instanceof CredentialSynchronizationError) {
          changedCredential = true;
          let sessionsRefreshed = true;
          try {
            await refreshSessions(provider);
          } catch {
            sessionsRefreshed = false;
          }
          current.status = "failed";
          current.message = sessionsRefreshed
            ? "The credentials changed, but Pi's model refresh failed. Check before retrying."
            : "The credentials changed, but Pi and session model refresh failed. Check before retrying.";
        } else if (changedCredential) {
          current.status = "failed";
          current.message =
            "The credentials changed, but model refresh failed. Check before retrying.";
        } else if (
          abort.signal.aborted &&
          (error === abort.signal.reason || (error instanceof Error && error.name === "AbortError"))
        ) {
          current.status = "canceled";
        } else {
          current.status = "failed";
          current.message = failureMessage(provider, error);
        }
      } finally {
        let finalStatus = current.status;
        current.status = "working";
        try {
          await settleDeviceId();
        } catch {
          finalStatus = "failed";
          current.message = current.message
            ? `${current.message} Pi's device identity could not be saved.`
            : changedCredential
              ? "The credentials changed, but Pi's device identity could not be saved."
              : "Pi's device identity could not be saved. Provider setup did not complete.";
        }
        while (refreshRequested) {
          const queued = refreshRequested;
          refreshRequested = undefined;
          let succeeded = false;
          if (!closed) {
            try {
              await refreshAll();
              succeeded = true;
            } catch {
              // refreshAll records the failure for the provider state.
            }
          }
          queued.finish(succeeded);
        }
        current.status = finalStatus;
        pending?.finish();
        controller = undefined;
        onChange();
        if (!closed) onOutcome(current);
      }
    });
    return id;
  }

  return {
    providers,
    providerStatus: (provider: string) => runtime.getProviderAuthStatus(provider),
    credentialIds: async () => (await runtime.listCredentials()).map((entry) => entry.providerId),
    llamaRecovery,
    refreshFailed: () => refreshFailed,
    login: (provider: string, method: Method) => begin(provider, method),
    async logout(provider: string) {
      const selected = providers().some((item) => item.id === provider);
      const storedUnregistered =
        !selected &&
        (await runtime.listCredentials()).some((entry) => entry.providerId === provider);
      return begin(provider, "logout", storedUnregistered);
    },
    snapshot: () => (state ? structuredClone(state) : undefined),
    acknowledge(id: string) {
      if (state?.id !== id) return;
      if (state.status === "working")
        throw new Error("The provider operation is still in progress.");
      state = undefined;
      onChange();
    },
    async refresh(waitForCompletion = false) {
      if (closed) throw new Error("Provider setup is closed.");
      if (llamaCatalogRefresh) throw new ProviderOperationBusyError();
      if (editing) throw new ProviderOperationBusyError();
      if (state?.status === "working") {
        if (!refreshRequested) {
          let finish!: (success: boolean) => void;
          const completed = new Promise<boolean>((resolve) => (finish = resolve));
          refreshRequested = { completed, finish };
        }
        if (waitForCompletion) {
          if (!(await refreshRequested.completed))
            throw new Error("Cannot refresh Pi provider configuration.");
          return "complete" as const;
        }
        return "queued" as const;
      }
      if (refreshing) {
        if (llamaRefreshing) throw new ProviderOperationBusyError();
        await refreshing;
        return "complete" as const;
      }
      const current = refreshAll();
      refreshing = current;
      try {
        await current;
      } finally {
        if (refreshing === current) refreshing = undefined;
      }
      return "complete" as const;
    },
    async refreshLlama() {
      if (closed) throw new Error("Provider setup is closed.");
      if (state?.status === "working" || refreshing || llamaCatalogRefresh || editing)
        throw new ProviderOperationBusyError();
      const current = Promise.resolve().then(() => refreshLlamaNow());
      llamaRefreshing = true;
      refreshing = current;
      try {
        await current;
      } finally {
        if (refreshing === current) refreshing = undefined;
        llamaRefreshing = false;
      }
    },
    async editConfiguration(provider: string, save: () => Promise<void>) {
      if (closed) throw new Error("Provider setup is closed.");
      if (state?.status === "working" || refreshing || llamaCatalogRefresh || editing)
        throw new ProviderOperationBusyError();
      const current = Promise.resolve().then(async () => {
        await save();
        let failed = false;
        try {
          await refreshNow();
        } catch {
          failed = true;
        }
        try {
          await refreshSessions(provider);
        } catch {
          failed = true;
        }
        refreshFailed = failed;
        if (failed) throw new ProviderEditRefreshError();
      });
      editing = current;
      try {
        await current;
      } finally {
        if (editing === current) editing = undefined;
      }
    },
    respond(id: string, promptId: string, value: string) {
      if (state?.id !== id || state.status !== "working" || pending?.id !== promptId)
        throw new Error("The provider prompt is no longer pending.");
      if (
        state.prompt?.type === "select" &&
        !state.prompt.options.some((option) => option.id === value)
      )
        throw new Error("The selected provider option is not available.");
      if (state.prompt?.required && !value.trim()) throw new Error("An API key is required.");
      pending.finish(value);
    },
    cancel(id: string) {
      if (state?.id !== id || state.status !== "working" || !controller)
        throw new Error("The provider operation is no longer pending.");
      controller.abort();
    },
    async cancelAndWait(id: string) {
      const current = state;
      if (current?.id !== id) throw new Error("The provider operation is no longer available.");
      if (current.status === "working") {
        if (!controller) throw new Error("The provider operation cannot be canceled.");
        controller.abort();
      }
      await operation;
      return structuredClone(current);
    },
    async close() {
      closed = true;
      controller?.abort();
      llamaRecovery.close();
      try {
        await operation;
        await refreshing;
        if (editing) await Promise.allSettled([editing]);
      } finally {
        try {
          await llamaCatalogRefresh;
        } finally {
          await runtime.settleCredentialWrites();
        }
      }
    },
  };
}
