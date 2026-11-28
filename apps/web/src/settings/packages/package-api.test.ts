import { afterEach, expect, it, vi } from "vite-plus/test";
import { inspectPackages, readPackageOperation, startPackageOperation } from "./package-api";

afterEach(() => vi.unstubAllGlobals());

it("validates inspection and package operation responses", async () => {
  const target = { scope: "global" } as const;
  const operation = {
    id: "one",
    action: "update",
    status: "running",
    message: "",
    progress: [],
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        target,
        revision: "revision",
        projectTrusted: null,
        offline: false,
        packages: [],
      }),
    )
    .mockResolvedValueOnce(Response.json(operation))
    .mockResolvedValueOnce(Response.json({ operation: { ...operation, status: "uncertain" } }));
  vi.stubGlobal("fetch", fetch);
  expect((await inspectPackages(target)).revision).toBe("revision");
  expect((await startPackageOperation({ action: "update", target, revision: "revision" })).id).toBe(
    "one",
  );
  expect((await readPackageOperation())?.status).toBe("uncertain");
});

it("rejects a mismatched or malformed operation response", async () => {
  const target = { scope: "global" } as const;
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          id: "one",
          action: "remove",
          status: "running",
          message: "",
          progress: [],
        }),
      )
      .mockResolvedValueOnce(Response.json({})),
  );
  await expect(
    startPackageOperation({ action: "update", target, revision: "revision" }),
  ).rejects.toThrow("Cannot confirm");
  await expect(readPackageOperation()).rejects.toThrow("Cannot confirm");
});
