import {
  validatePiSettingsRequest,
  validateProviderDefaultsRequest,
  type PiSettingsRequest,
  type ProviderDefaultsRequest,
} from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";
import {
  DefaultsRuntimeChangedError,
  type DefaultsModelContext,
} from "../../pi/conversation/models/conversation-models";
import { ProjectTrustConflictError } from "../../pi/project-trust-store";
import {
  ProviderDefaultsChangedError,
  ProviderDefaultsFileError,
} from "../../pi/providers/settings/provider-defaults-file";
import { FileTargetUnavailableError } from "../../storage/versioned-file";
import type { createProviderSetupService } from "./provider-setup-service";

type Conversation = Pick<
  ReturnType<typeof createConversation>,
  "assertAdmission" | "hasRetained" | "snapshot" | "withDefaultsRuntime"
>;

class SelectionChangedError extends Error {
  constructor() {
    super("The selected conversation changed. Reload the defaults.");
  }
}

function settingsError(error: unknown, name: "provider-defaults" | "pi-settings") {
  if (
    error instanceof ProviderDefaultsChangedError ||
    error instanceof ProjectTrustConflictError ||
    error instanceof SelectionChangedError ||
    error instanceof DefaultsRuntimeChangedError
  )
    return { status: 409 as const, error: { code: `${name}-conflict`, message: error.message } };
  if (error instanceof ProviderDefaultsFileError || error instanceof FileTargetUnavailableError)
    return { status: 409 as const, error: { code: `${name}-rejected`, message: error.message } };
  return {
    status: 503 as const,
    error: {
      code: `${name}-failed`,
      message:
        name === "provider-defaults"
          ? "Cannot access Pi defaults. Check the settings files and project folder."
          : "Cannot access Pi settings. Check the settings files and project folder.",
    },
  };
}

export function providerDefaultsRoute(
  service: ReturnType<typeof createProviderSetupService>,
  conversation: Conversation,
  selectedView?: (controller: string | undefined) => string | null | undefined,
) {
  const app = new Hono();

  function assertAdmission() {
    try {
      conversation.assertAdmission();
    } catch {
      throw new ProviderDefaultsFileError("Goldfinch is preparing to quit.");
    }
  }

  function projectDirectory(target: ProviderDefaultsRequest["target"], controller?: string) {
    const project = target.project;
    if (!project) return undefined;
    if (project.kind === "folder") return project.cwd;
    const current = conversation.snapshot().session;
    const selected = selectedView ? selectedView(controller) : current?.sessionId;
    if (
      selected !== project.sessionId ||
      (!conversation.hasRetained(project.sessionId) && current?.sessionId !== project.sessionId)
    )
      throw new SelectionChangedError();
    const session = conversation.snapshot(project.sessionId).session;
    if (!session) throw new SelectionChangedError();
    return session.cwd;
  }

  async function withTarget<T>(
    target: ProviderDefaultsRequest["target"],
    controller: string | undefined,
    run: (
      cwd: string | undefined,
      assertSelection: () => void,
      modelContext: DefaultsModelContext | undefined,
    ) => Promise<T>,
  ): Promise<T> {
    assertAdmission();
    const cwd = projectDirectory(target, controller);
    const assertSelection = () => {
      assertAdmission();
      if (projectDirectory(target, controller) !== cwd) throw new SelectionChangedError();
    };
    const sessionId = target.project?.kind === "selected" ? target.project.sessionId : undefined;
    return conversation.withDefaultsRuntime(cwd, sessionId, (modelContext) =>
      run(cwd, assertSelection, modelContext),
    );
  }

  app.post("/provider-defaults", async (context) => {
    context.header("cache-control", "no-store");
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let request: ProviderDefaultsRequest;
    try {
      request = validateProviderDefaultsRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid provider defaults request." } },
        400,
      );
    }

    try {
      return await withTarget(
        request.target,
        context.req.header("x-goldfinch-controller"),
        async (cwd, assertSelection, modelContext) => {
          const defaults = (await service.get()).defaults;
          if (request.action === "load") {
            const state = await defaults.load(request.target, cwd, modelContext);
            assertSelection();
            modelContext?.assertValid();
            return context.json(state);
          }
          const result = await defaults.save(request, cwd, assertSelection, modelContext);
          if (result.status !== "saved") {
            assertSelection();
            modelContext?.assertValid();
          }
          return context.json(result);
        },
      );
    } catch (error) {
      const failure = settingsError(error, "provider-defaults");
      return context.json({ error: failure.error }, failure.status);
    }
  });

  app.post("/pi-settings", async (context) => {
    context.header("cache-control", "no-store");
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let request: PiSettingsRequest;
    try {
      request = validatePiSettingsRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid Pi settings request." } },
        400,
      );
    }

    try {
      return await withTarget(
        request.target,
        context.req.header("x-goldfinch-controller"),
        async (cwd, assertSelection, modelContext) => {
          const settings = (await service.get()).defaults.settings;
          if (request.action === "load") {
            const state = await settings.load(request, cwd, modelContext);
            assertSelection();
            modelContext?.assertValid();
            return context.json(state);
          }
          return context.json(await settings.save(request, cwd, assertSelection, modelContext));
        },
      );
    } catch (error) {
      const failure = settingsError(error, "pi-settings");
      return context.json({ error: failure.error }, failure.status);
    }
  });
  return app;
}
