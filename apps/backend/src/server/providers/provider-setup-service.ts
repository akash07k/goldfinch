import { join } from "node:path";
import {
  resolveFeedbackSettings,
  type ClassifiedFeedback,
  type FeedbackSettings,
  type LlamaRecoveryState,
} from "contracts";
import { CredentialSettlementError } from "../../pi/conversation/lifecycle/conversation-runtime";

export function createProviderSetupService(
  dataRoot: string,
  refreshSessions: (provider?: string, signal?: AbortSignal) => Promise<void>,
  feedback?: {
    settings: () => FeedbackSettings | undefined;
    publish?: (event: ClassifiedFeedback) => void;
    record?: (event: ClassifiedFeedback) => void;
    recordLlama?: (state: LlamaRecoveryState) => void;
    report: (error: Error) => void;
  },
) {
  let closed = false;
  let pending: ReturnType<typeof initialize> | undefined;

  async function initialize() {
    const [
      sdk,
      { createProviderSetup },
      { loadBundledLlamaProvider },
      { createProviderEditor },
      { discoverProviderModels },
      { loadModelsConfig },
      { createProviderDefaults },
    ] = await Promise.all([
      import("@earendil-works/pi-coding-agent"),
      import("../../pi/providers/provider-setup"),
      import("../../pi/providers/builtin/llama"),
      import("../../pi/providers/editor/provider-editor"),
      import("../../pi/providers/provider-discovery"),
      import("../../pi/providers/editor/models-config-file"),
      import("../../pi/providers/settings/defaults/provider-defaults"),
    ]);
    const runtime = await sdk.ModelRuntime.create({ allowModelNetwork: false });
    const agentDir = sdk.getAgentDir();
    const settings = sdk.SettingsManager.create(dataRoot, agentDir, { projectTrusted: false });
    async function refreshBuiltins() {
      await settings.reload();
      if (settings.drainErrors().length) throw new Error("Cannot load Pi settings.");
      const extensions = settings.getGlobalSettings().extensions;
      const manager = new sdk.DefaultPackageManager({
        cwd: dataRoot,
        agentDir,
        settingsManager: sdk.SettingsManager.inMemory({ extensions }),
        builtinExtensions: ["llama.cpp"],
      });
      const resolved = await manager.resolve();
      const enabled = resolved.extensions.some(
        (extension) => extension.path === "builtin:llama.cpp" && extension.enabled,
      );
      const registered = runtime.getRegisteredNativeProvider("llama.cpp");
      if (enabled && !registered) runtime.registerNativeProvider(await loadBundledLlamaProvider());
      if (!enabled && registered) runtime.unregisterProvider("llama.cpp");
    }
    const setup = createProviderSetup(
      runtime,
      refreshSessions,
      () => {},
      () => settings.getOrCreateDeviceId(),
      async () => {
        await settings.flush();
        if (settings.drainErrors().length) throw new Error("Cannot save Pi settings.");
      },
      refreshBuiltins,
      (outcome) => {
        if (!feedback?.publish && !feedback?.record) return;
        try {
          const settings = resolveFeedbackSettings(feedback.settings());
          const kind = outcome.status === "failed" ? "error" : "completion";
          const operation = outcome.operation === "logout" ? "Credential removal" : "Sign in";
          const result = outcome.status === "complete" ? "complete" : outcome.status;
          // Flow messages are fixed texts, so they cannot carry credentials.
          const reason =
            outcome.status === "failed" && outcome.message ? ` ${outcome.message}` : "";
          const event: ClassifiedFeedback = {
            kind,
            operationId: outcome.id,
            message: `${outcome.provider}: ${operation} ${result}.${reason}`,
            completion: kind === "completion",
            ...settings.events[kind],
            soundOrder: settings.soundOrder,
            soundTheme: settings.soundTheme,
          };
          feedback.record?.(event);
          feedback.publish?.(event);
        } catch (error) {
          feedback.report(error instanceof Error ? error : new Error(String(error)));
        }
      },
      (state) => feedback?.recordLlama?.(state),
    );
    try {
      await setup.refresh();
    } catch {
      // The setup state exposes the failure while authentication remains available.
    }
    return {
      ...setup,
      defaults: createProviderDefaults(runtime, agentDir),
      editor: {
        ...createProviderEditor(runtime, setup, join(agentDir, "models.json")),
        discover: (request: Parameters<typeof discoverProviderModels>[3]) =>
          discoverProviderModels(runtime, setup, join(agentDir, "models.json"), request),
        definitionIds: async () =>
          Object.keys((await loadModelsConfig(join(agentDir, "models.json"))).config.providers),
      },
    };
  }

  return {
    async get() {
      if (closed) throw new Error("Provider setup is closed.");
      const current = (pending ??= initialize());
      try {
        const setup = await current;
        if (closed) throw new Error("Provider setup is closed.");
        return setup;
      } catch (error) {
        if (!closed && pending === current) pending = undefined;
        throw error;
      }
    },
    async close() {
      closed = true;
      if (!pending) return;
      const setup = await pending;
      try {
        await setup.close();
      } catch (error) {
        throw new CredentialSettlementError([error]);
      }
    },
  };
}
