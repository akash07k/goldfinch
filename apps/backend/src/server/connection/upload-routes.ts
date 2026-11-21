import { Hono } from "hono";
import { createUploads, validUpload } from "./uploads";

export function uploadRoutes(
  uploads: ReturnType<typeof createUploads>,
  reportError: (error: Error) => void,
) {
  const app = new Hono();

  app.post("/", async (context) => {
    const id = context.req.query("id") ?? "";
    const name = context.req.query("name") ?? "";
    if (!validUpload(id, name))
      return context.json({ error: { code: "invalid-upload", message: "Invalid upload." } }, 400);
    try {
      return context.json({ path: await uploads.write(id, name, context.req.raw.body) });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        { error: { code: "upload-failed", message: `Cannot upload file: ${failure.message}` } },
        500,
      );
    }
  });

  app.post("/discard", async (context) => {
    const value: unknown = await context.req.json().catch(() => undefined);
    if (
      typeof value !== "object" ||
      value === null ||
      !("id" in value) ||
      typeof value.id !== "string" ||
      !("name" in value) ||
      typeof value.name !== "string" ||
      !validUpload(value.id, value.name)
    )
      return context.json({ error: { code: "invalid-upload", message: "Invalid upload." } }, 400);
    try {
      await uploads.discard(value.id, value.name);
      return context.json({ ok: true });
    } catch (error) {
      const failure = error instanceof Error ? error : new Error(String(error));
      reportError(failure);
      return context.json(
        {
          error: {
            code: "upload-cleanup-failed",
            message: `Cannot remove upload: ${failure.message}`,
          },
        },
        500,
      );
    }
  });
  return app;
}
