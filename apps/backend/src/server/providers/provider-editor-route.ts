import { validateProviderDiscoveryRequest, validateProviderEditorAction } from "contracts";
import { Hono } from "hono";
import {
  ModelsConfigChangedError,
  ModelsConfigError,
} from "../../pi/providers/editor/models-config-file";
import { ProviderEditorError } from "../../pi/providers/editor/provider-editor";
import {
  ProviderEditRefreshError,
  ProviderOperationBusyError,
} from "../../pi/providers/provider-setup";
import type { createProviderSetupService } from "./provider-setup-service";

export function providerEditorRoute(service: ReturnType<typeof createProviderSetupService>) {
  const app = new Hono();

  app.get("/", async (context) => {
    try {
      return context.json(await (await service.get()).editor.load());
    } catch (error) {
      const message =
        error instanceof ModelsConfigError
          ? error.message
          : "Cannot load Pi provider configuration. Check it and try again.";
      return context.json({ error: { code: "provider-editor-unavailable", message } }, 503);
    }
  });

  app.post("/discover", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let request: ReturnType<typeof validateProviderDiscoveryRequest>;
    try {
      request = validateProviderDiscoveryRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid provider discovery request." } },
        400,
      );
    }
    try {
      return context.json(await (await service.get()).editor.discover(request));
    } catch (error) {
      if (error instanceof ModelsConfigChangedError)
        return context.json(
          { error: { code: "provider-editor-conflict", message: error.message } },
          409,
        );
      if (error instanceof ProviderEditorError || error instanceof ProviderOperationBusyError)
        return context.json(
          { error: { code: "provider-discovery-failed", message: error.message } },
          409,
        );
      return context.json(
        {
          error: {
            code: "provider-discovery-failed",
            message: "Cannot discover models. Add them manually.",
          },
        },
        503,
      );
    }
  });

  app.post("/", async (context) => {
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let action: ReturnType<typeof validateProviderEditorAction>;
    try {
      action = validateProviderEditorAction(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid provider editor action." } },
        400,
      );
    }
    try {
      await (await service.get()).editor.apply(action);
      return context.json({ ok: true });
    } catch (error) {
      if (error instanceof ModelsConfigChangedError)
        return context.json(
          { error: { code: "provider-editor-conflict", message: error.message } },
          409,
        );
      if (
        error instanceof ModelsConfigError ||
        error instanceof ProviderEditorError ||
        error instanceof ProviderOperationBusyError ||
        error instanceof ProviderEditRefreshError
      )
        return context.json(
          { error: { code: "provider-editor-rejected", message: error.message } },
          409,
        );
      return context.json(
        {
          error: {
            code: "provider-editor-failed",
            message: "Cannot save provider configuration. Check it and try again.",
          },
        },
        503,
      );
    }
  });
  return app;
}
