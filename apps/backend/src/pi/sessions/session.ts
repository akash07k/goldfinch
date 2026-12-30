import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  type AgentSession,
  type AgentSessionRuntimeDiagnostic,
  createAgentSessionFromServices,
  createAgentSessionServices,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  getAgentDir,
  initTheme,
  type ModelRuntime,
  resolveModelScopeWithDiagnostics,
  type SessionManager,
  type SessionStartEvent,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { llamaExtension } from "../providers/builtin/llama";
import { clearedEntryType } from "./manager";
import type { createQuestionFormTool } from "../extensions/question-form-tool";
import type { createQuestionRelayTools } from "../conversation/questions/question-relay-tools";
import { resolveProjectTrust, type ProjectTrustAnswer } from "./trust";
import { loaderDiagnostics } from "./resource-diagnostic";
import { createQuestionPromptIntegration, questionGuidance } from "../extensions/question-prompt";

type Bindings = Parameters<AgentSession["bindExtensions"]>[0];
type RequiredBindings = Bindings & { onError: NonNullable<Bindings["onError"]> };

const generalChatPrompt =
  "You are a general-purpose assistant. Help with the user's requests accurately and clearly. Use available tools when useful, including file and command tools when appropriate. Commands and file changes affect the backend machine; ask before consequential actions. The working directory is scratch workspace storage, not a security sandbox.";

export async function startPiSession(options: {
  sessionManager: SessionManager;
  chat?: boolean;
  sessionStartEvent?: SessionStartEvent;
  initialSelection?: {
    provider: string;
    modelId: string;
    thinkingLevel: AgentSession["thinkingLevel"];
  };
  askProjectTrust: (
    cwd: string,
    parent: string | undefined,
  ) => Promise<ProjectTrustAnswer | undefined>;
  bindings: RequiredBindings | ((session: AgentSession) => RequiredBindings);
  onCredentialWrites?: (settle: () => Promise<void>) => void;
  onModelRuntime?: (runtime: ModelRuntime) => Promise<void>;
  askUserTool?: ReturnType<typeof createQuestionFormTool>;
  questionRelayTools?: ReturnType<typeof createQuestionRelayTools>;
}): Promise<
  | {
      session: AgentSession;
      diagnostics: AgentSessionRuntimeDiagnostic[];
      resourceDiagnostics: AgentSessionRuntimeDiagnostic[];
    }
  | undefined
> {
  const cwd = options.sessionManager.getCwd();
  if (!isAbsolute(cwd) || !(await stat(cwd)).isDirectory()) {
    throw new Error(`Pi working directory is not an absolute directory: ${cwd}`);
  }
  const agentDir = getAgentDir();
  const questionPrompt = createQuestionPromptIntegration(
    options.chat ? generalChatPrompt : undefined,
  );
  const trusted = await resolveProjectTrust(cwd, agentDir, options.askProjectTrust);
  if (trusted === undefined) return undefined;

  const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: trusted });
  initTheme(settingsManager.getTheme());
  const resources = process.env.GOLDFINCH_PI_RESOURCES;
  const skills = Bun.isStandaloneExecutable
    ? resources && isAbsolute(resources)
      ? join(resources, "goldfinch-skills")
      : undefined
    : join(import.meta.dir, "..", "..", "..", "skills");
  if (!skills) throw new Error("Cannot locate Goldfinch's bundled skills.");
  const services = await createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager,
    resourceLoaderOptions: {
      additionalSkillPaths: [skills],
      ...(options.chat && {
        systemPromptOverride: (base: string | undefined) => base ?? generalChatPrompt,
      }),
      appendSystemPromptOverride: (base) => [...base, questionGuidance],
      extensionFactories: [
        { name: "codemode", factory: createCodemodeExtension(), replaceable: true, builtin: true },
        {
          name: "tool-search",
          factory: createToolSearchExtension(),
          replaceable: true,
          builtin: true,
        },
        { name: "mcp", factory: createMcpExtension(), replaceable: true, builtin: true },
        llamaExtension,
        questionPrompt.extension,
      ],
    },
  });
  const modelRuntime = services.modelRuntime;
  options.onCredentialWrites?.(() => modelRuntime.settleCredentialWrites());
  await options.onModelRuntime?.(modelRuntime);
  const resourceDiagnostics = loaderDiagnostics(services.resourceLoader);
  const diagnostics: AgentSessionRuntimeDiagnostic[] = [
    ...services.diagnostics,
    ...settingsManager.drainErrors().map(({ scope, path, error }) => ({
      type: "error" as const,
      message: `Cannot load ${scope} Pi settings${path ? ` (${path})` : ""}: ${error.message}`,
    })),
    ...resourceDiagnostics,
  ];
  if (!trusted) {
    diagnostics.push({
      type: "warning",
      message: "This Pi project is untrusted; protected project resources will not be loaded.",
    });
  }
  const modelError = services.modelRuntime.getError();
  if (modelError) diagnostics.push({ type: "error", message: modelError });
  const errors = diagnostics.filter((entry) => entry.type === "error");
  if (errors.length > 0) throw new Error(errors.map((entry) => entry.message).join("\n"));

  const enabledModels = settingsManager.getEnabledModels();
  const context = options.sessionManager.buildSessionContext();
  // Pi treats a session without messages as new, but a cleared one keeps its model and thinking.
  const cleared =
    !context.messages.length &&
    options.sessionManager
      .getBranch()
      .some((entry) => entry.type === "custom" && entry.customType === clearedEntryType);
  const resumed = cleared || context.messages.length > 0;
  let scope = enabledModels?.length
    ? await resolveModelScopeWithDiagnostics(enabledModels, services.modelRuntime)
    : { scopedModels: [], diagnostics: [] };
  const configuredLlama =
    !options.initialSelection &&
    (resumed
      ? context.model?.provider === "llama.cpp" && context.model.modelId
      : settingsManager.getDefaultProvider() === "llama.cpp" && settingsManager.getDefaultModel());
  const missingEnabledLlama =
    !options.initialSelection &&
    !resumed &&
    scope.diagnostics.some(
      (entry) => entry.code === "no-match" && entry.pattern.toLowerCase().startsWith("llama.cpp/"),
    );
  const missingConfiguredLlama =
    configuredLlama &&
    (resumed || !enabledModels?.length || missingEnabledLlama) &&
    !services.modelRuntime.getModel("llama.cpp", configuredLlama);
  const missingRequestedLlama =
    options.initialSelection?.provider === "llama.cpp" &&
    !services.modelRuntime.getModel("llama.cpp", options.initialSelection.modelId);
  if (
    missingConfiguredLlama ||
    missingRequestedLlama ||
    (missingEnabledLlama && scope.scopedModels.length === 0)
  ) {
    const refresh = await services.modelRuntime.refresh({ providers: ["llama.cpp"], force: true });
    const error = refresh.errors.get("llama.cpp");
    if (error)
      throw new Error(
        "Cannot refresh the llama.cpp model catalog. Check the router and provider settings.",
      );
    if (refresh.aborted) throw new Error("The llama.cpp model catalog refresh was canceled.");
    if (enabledModels?.length) {
      scope = await resolveModelScopeWithDiagnostics(enabledModels, services.modelRuntime);
    }
  }
  diagnostics.push(...scope.diagnostics);
  const requested = options.initialSelection;
  const requestedModel = requested
    ? services.modelRuntime.getModel(requested.provider, requested.modelId)
    : undefined;
  if (requested && (!requestedModel || !(await modelRuntime.checkAuth(requested.provider))))
    throw new Error(
      `Cannot restore model ${requested.provider}/${requested.modelId}. Choose another model.`,
    );
  // Pi only restores the saved model when there are messages, so pass it for a cleared session.
  const clearedModel =
    cleared && context.model && (await modelRuntime.checkAuth(context.model.provider))
      ? services.modelRuntime.getModel(context.model.provider, context.model.modelId)
      : undefined;
  const selected = resumed
    ? undefined
    : (scope.scopedModels.find(
        ({ model }) =>
          model.provider === settingsManager.getDefaultProvider() &&
          model.id === settingsManager.getDefaultModel(),
      ) ?? scope.scopedModels[0]);
  const { session, modelFallbackMessage } = await createAgentSessionFromServices({
    services,
    sessionManager: options.sessionManager,
    sessionStartEvent: options.sessionStartEvent,
    model: requestedModel ?? clearedModel ?? selected?.model,
    thinkingLevel:
      requested?.thinkingLevel ??
      (cleared
        ? (context.thinkingLevel as AgentSession["thinkingLevel"])
        : selected?.thinkingLevel),
    scopedModels: scope.scopedModels,
    customTools: [
      ...(options.askUserTool ? [options.askUserTool] : []),
      ...(options.questionRelayTools ?? []),
    ],
  });
  questionPrompt.installProjection(session);
  try {
    const modelAvailable =
      session.model && services.modelRuntime.getModel(session.model.provider, session.model.id);
    const expectedLlama = resumed || !selected ? configuredLlama : undefined;
    if (
      expectedLlama &&
      (session.model?.provider !== "llama.cpp" || session.model.id !== expectedLlama)
    ) {
      throw new Error(
        `Cannot restore the configured llama.cpp model "${expectedLlama}". Check the router, credentials and Pi model catalog.`,
      );
    }
    if (!modelAvailable) {
      throw Object.assign(
        new Error(
          "No Pi model is available. Open provider setup or load a llama.cpp model, then retry opening the conversation.",
        ),
        { code: "NO_MODEL_AVAILABLE" },
      );
    }
    if (modelFallbackMessage) diagnostics.push({ type: "warning", message: modelFallbackMessage });
    const bindings =
      typeof options.bindings === "function" ? options.bindings(session) : options.bindings;
    await session.bindExtensions(bindings);
    if (requested) {
      if (
        session.model?.provider !== requested.provider ||
        session.model.id !== requested.modelId ||
        session.thinkingLevel !== requested.thinkingLevel
      )
        throw new Error(
          "Cannot restore the requested model and thinking level. Choose another model.",
        );
      options.sessionManager.appendModelChange(requested.provider, requested.modelId);
      options.sessionManager.appendThinkingLevelChange(requested.thinkingLevel);
    } else if (cleared && context.model && !clearedModel && session.model) {
      diagnostics.push({
        type: "warning",
        message: `Could not restore model ${context.model.provider}/${context.model.modelId}. Using ${session.model.provider}/${session.model.id}`,
      });
      // Pi saves the fallback for a session without messages. Keep the saved choice instead.
      options.sessionManager.appendModelChange(context.model.provider, context.model.modelId);
      options.sessionManager.appendThinkingLevelChange(context.thinkingLevel);
    }
    return { session, diagnostics, resourceDiagnostics };
  } catch (error) {
    session.dispose();
    throw error;
  }
}
