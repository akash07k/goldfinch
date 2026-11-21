import { Hono } from "hono";
import { apiOrigin } from "../api-origin";
import { createController } from "./controller";
import type { createUploads } from "./uploads";
import { uploadRoutes } from "./upload-routes";

export function createRemoteApi(
  backend: Hono,
  controller: ReturnType<typeof createController> = createController(),
  browserOrigins: readonly string[] = [],
  uploads?: ReturnType<typeof createUploads>,
  reportError?: (error: Error) => void,
  canConnect: () => boolean = () => true,
) {
  const app = new Hono();
  const id = (request: Request) => request.headers.get("x-goldfinch-controller") ?? "";
  const stale = {
    error: { code: "controller-expired", message: "The backend connection is no longer active." },
  };

  app.use(
    "/api/*",
    apiOrigin(() => ({ remote: true, browserOrigins })),
  );
  app.post("/api/controller", (context) =>
    canConnect()
      ? context.json({ id: controller.acquire(performance.now()) })
      : context.json(
          { error: { code: "shutting-down", message: "The backend is preparing to shut down." } },
          503,
        ),
  );
  app.post("/api/controller/heartbeat", (context) =>
    controller.heartbeat(id(context.req.raw), performance.now())
      ? context.json({ ok: true })
      : context.json(stale, 409),
  );
  app.post("/api/controller/release", (context) =>
    controller.release(id(context.req.raw), performance.now())
      ? context.json({ ok: true })
      : context.json(stale, 409),
  );
  app.use("/api/*", async (context, next) => {
    const token =
      context.req.path === "/api/events"
        ? (context.req.query("controller") ?? "")
        : id(context.req.raw);
    const finish = controller.begin(token, performance.now());
    if (!finish) return context.json(stale, 409);
    try {
      await next();
    } finally {
      finish();
    }
  });
  if (uploads && reportError) app.route("/api/uploads", uploadRoutes(uploads, reportError));
  app.all("/api/*", (context) => backend.fetch(context.req.raw));
  return app;
}
