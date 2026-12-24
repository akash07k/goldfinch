import {
  validateLlamaRecoveryAction,
  validateLlamaRecoveryState,
  validateProviderSetupAction,
  validateProviderSetupState,
} from "contracts";
import { Hono } from "hono";
import { LlamaRecoveryError } from "../../pi/providers/llama-recovery";
import { ProviderOperationBusyError } from "../../pi/providers/provider-setup";
import { providerEditorRoute } from "./provider-editor-route";
import type { createProviderSetupService } from "./provider-setup-service";

export function providerSetupRoute(
  service: ReturnType<typeof createProviderSetupService>,
  assertAdmission?: () => void,
) {
  const app = new Hono();

  app.use("*", async (context, next) => {
    context.header("cache-control", "no-store");
    await next();
  });

  app.route("/editor", providerEditorRoute(service));

  app.get("/llama", async (context) => {
    try {
      const setup = await service.get();
      return context.json(validateLlamaRecoveryState(setup.llamaRecovery.snapshot()));
    } catch {
      return context.json(
        { error: { code: "provider-unavailable", message: "Cannot load llama.cpp models." } },
        503,
      );
    }
  });

  app.post("/llama", async (context) => {
    let action: ReturnType<typeof validateLlamaRecoveryAction>;
    try {
      action = validateLlamaRecoveryAction(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid llama.cpp model action." } },
        400,
      );
    }
    let setup: Awaited<ReturnType<typeof service.get>>;
    try {
      setup = await service.get();
    } catch {
      return context.json(
        { error: { code: "provider-unavailable", message: "Cannot load llama.cpp models." } },
        503,
      );
    }
    if (!assertAdmission)
      return context.json(
        {
          error: {
            code: "quit-state-unavailable",
            message: "Cannot check Goldfinch's Quit state.",
          },
        },
        503,
      );
    try {
      assertAdmission();
    } catch {
      return context.json(
        { error: { code: "shutting-down", message: "Goldfinch is preparing to quit." } },
        409,
      );
    }
    try {
      setup.llamaRecovery.start(action);
      return context.json(validateLlamaRecoveryState(setup.llamaRecovery.snapshot()), 202);
    } catch (error) {
      return context.json(
        {
          error: {
            code: "llama-action-rejected",
            message:
              error instanceof LlamaRecoveryError || error instanceof ProviderOperationBusyError
                ? error.message
                : "Wait for the current operation or update the router model list and try again.",
          },
        },
        409,
      );
    }
  });

  app.get("/", async (context) => {
    try {
      const setup = await service.get();
      let definitions: Set<string> | undefined;
      try {
        definitions = new Set(await setup.editor.definitionIds());
      } catch {
        // Authentication remains available even when the shared definitions cannot be read.
      }
      let credentials: Set<string> | undefined;
      try {
        credentials = new Set(await setup.credentialIds());
      } catch {
        // Registered providers remain available even when stored credentials cannot be listed.
      }
      const errors = [
        !definitions ? "Cannot read Pi provider definitions. Check models.json." : "",
        !credentials ? "Cannot read Pi stored credentials. Check auth.json." : "",
        definitions?.has("")
          ? "An empty provider ID in models.json must be repaired manually."
          : "",
        credentials?.has("") ? "An empty provider ID in auth.json must be repaired manually." : "",
        setup.refreshFailed()
          ? "Cannot refresh Pi provider configuration. Check it and try again."
          : "",
      ].filter(Boolean);
      const providers = setup.providers();
      const registered = new Set(providers.map((provider) => provider.id));
      return context.json(
        validateProviderSetupState({
          providers: [
            ...providers.map((provider) => ({
              ...provider,
              ...(definitions ? { hasDefinition: definitions.has(provider.id) } : {}),
              ...(credentials ? { hasStoredCredential: credentials.has(provider.id) } : {}),
            })),
            ...[...new Set([...(definitions ?? []), ...(credentials ?? [])])]
              .filter((id) => id !== "" && !registered.has(id))
              .map((id) => {
                const status = setup.providerStatus(id);
                return {
                  id,
                  name: id,
                  hasDefinition: definitions?.has(id),
                  hasStoredCredential: credentials?.has(id),
                  unregistered: true,
                  status:
                    credentials?.has(id) && status.source !== "stored"
                      ? { configured: false, source: "stored" }
                      : status,
                  methods: [],
                };
              }),
          ],
          ...(errors.length ? { configurationError: errors.join(" ") } : {}),
          flow: setup.snapshot() ?? null,
        }),
      );
    } catch {
      return context.json(
        { error: { code: "provider-unavailable", message: "Cannot load Pi provider setup." } },
        503,
      );
    }
  });

  app.post("/", async (context) => {
    let action: ReturnType<typeof validateProviderSetupAction>;
    try {
      action = validateProviderSetupAction(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid provider setup action." } },
        400,
      );
    }
    let setup: Awaited<ReturnType<typeof service.get>>;
    try {
      setup = await service.get();
    } catch {
      return context.json(
        { error: { code: "provider-unavailable", message: "Cannot load Pi provider setup." } },
        503,
      );
    }
    try {
      switch (action.type) {
        case "refresh":
          return context.json({ ok: true, refresh: await setup.refresh(action.waitForCompletion) });
        case "refresh-llama":
          await setup.refreshLlama();
          break;
        case "login":
          setup.login(action.provider, action.method);
          break;
        case "logout":
          await setup.logout(action.provider);
          break;
        case "acknowledge":
          setup.acknowledge(action.id);
          break;
        case "respond":
          setup.respond(action.id, action.promptId, action.value);
          break;
        case "cancel":
          if (action.waitForCompletion)
            return context.json({ ok: true, flow: await setup.cancelAndWait(action.id) });
          setup.cancel(action.id);
          break;
      }
      return context.json({ ok: true });
    } catch (error) {
      if (error instanceof ProviderOperationBusyError)
        return context.json({ error: { code: "provider-busy", message: error.message } }, 409);
      if (action.type === "refresh")
        return context.json(
          {
            error: {
              code: "provider-refresh-failed",
              message: "Cannot refresh Pi provider configuration. Check it and try again.",
            },
          },
          503,
        );
      if (action.type === "refresh-llama")
        return context.json(
          {
            error: {
              code: "llama-refresh-failed",
              message:
                "Cannot refresh llama.cpp models. Check its setup, server, and Pi offline settings.",
            },
          },
          503,
        );
      return context.json(
        {
          error: {
            code: "provider-action-rejected",
            message: "The provider action is unavailable, expired, or another operation is active.",
          },
        },
        409,
      );
    }
  });

  return app;
}
