import { validatePackageManagerRequest, type PackageManagerRequest } from "contracts";
import { Hono } from "hono";
import type { createConversation } from "../../pi/conversation/conversation";
import type { createPackageService } from "../../pi/packages/package-service";
import { managerProject, ManagerSelectionChangedError } from "../manager-project";

type Conversation = Pick<
  ReturnType<typeof createConversation>,
  "assertAdmission" | "hasRetained" | "snapshot" | "mcpSessionTrust"
>;

export function packageRoute(
  service: ReturnType<typeof createPackageService>,
  conversation: Conversation,
  selectedView?: (controller: string | undefined) => string | null | undefined,
) {
  const app = new Hono();
  app.get("/package-operation", (context) => {
    context.header("cache-control", "no-store");
    return context.json({ operation: service.snapshot() });
  });
  app.post("/packages", async (context) => {
    context.header("cache-control", "no-store");
    if (context.req.header("content-type")?.split(";")[0]?.trim() !== "application/json")
      return context.json(
        { error: { code: "invalid-content-type", message: "Expected JSON" } },
        415,
      );
    let request: PackageManagerRequest;
    try {
      request = validatePackageManagerRequest(await context.req.json());
    } catch {
      return context.json(
        { error: { code: "invalid-request", message: "Invalid Pi package request." } },
        400,
      );
    }
    try {
      const { cwd, sessionTrust, assertCurrent } = managerProject(
        conversation,
        request.target,
        context.req.header("x-goldfinch-controller"),
        selectedView,
        "package manager",
      );
      if (request.action === "inspect") {
        const state = await service.inspect(request.target, cwd, sessionTrust());
        assertCurrent();
        return context.json(state);
      }
      return context.json(service.start(request, cwd, sessionTrust, assertCurrent), 202);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return context.json(
        {
          error: {
            code:
              error instanceof ManagerSelectionChangedError
                ? "package-conflict"
                : "package-rejected",
            message,
          },
        },
        409,
      );
    }
  });
  return app;
}
