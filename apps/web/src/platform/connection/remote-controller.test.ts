import { afterEach, expect, it, vi } from "vite-plus/test";
import { requestJson, setRemoteMode } from "../http";
import { connectRemoteController } from "./remote-controller";

afterEach(() => {
  setRemoteMode(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("claims, renews and releases a controller without replaying actions", async () => {
  vi.useFakeTimers();
  setRemoteMode(true);
  const fetchMock = vi.fn<typeof globalThis.fetch>();
  fetchMock
    .mockResolvedValueOnce(Response.json({ id: "first" }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  const ready = vi.fn();
  const lost = vi.fn();
  const controller = connectRemoteController(ready, lost);
  await vi.waitFor(() => expect(ready).toHaveBeenCalledWith("first"));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/controller/heartbeat");
  controller.close();
  await vi.waitFor(() => expect(fetchMock.mock.calls[2]?.[0]).toBe("/api/controller/release"));
  await expect(requestJson("/api/action", "Failed")).rejects.toThrow("not connected");
  expect(lost).not.toHaveBeenCalled();
});

it("retries a refused connection without replaying mutations", async () => {
  vi.useFakeTimers();
  setRemoteMode(true);
  const fetchMock = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("", { status: 409 }))
    .mockResolvedValueOnce(Response.json({ id: "second" }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  const ready = vi.fn();
  const lost = vi.fn();
  const controller = connectRemoteController(ready, lost);
  await vi.waitFor(() =>
    expect(lost).toHaveBeenCalledWith("Cannot connect to the backend (HTTP 409)."),
  );
  expect(ready).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ready).toHaveBeenCalledWith("second");
  controller.close();
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    "/api/controller",
    "/api/controller",
    "/api/controller/release",
  ]);
});

it("fences actions when a heartbeat loses ownership", async () => {
  vi.useFakeTimers();
  setRemoteMode(true);
  const fetchMock = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ id: "first" }))
    .mockResolvedValueOnce(new Response("", { status: 409 }))
    .mockResolvedValueOnce(new Response("", { status: 409 }));
  vi.stubGlobal("fetch", fetchMock);
  const ready = vi.fn();
  const lost = vi.fn();
  const controller = connectRemoteController(ready, lost);
  await vi.waitFor(() => expect(ready).toHaveBeenCalledOnce());
  await vi.advanceTimersByTimeAsync(10_000);
  expect(lost).toHaveBeenCalledWith("The remote backend connection was lost.");
  await expect(requestJson("/api/action", "Failed")).rejects.toThrow("not connected");
  expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain("/api/action");
  controller.close();
});

it("releases a claim that arrives after the frontend closes", async () => {
  setRemoteMode(true);
  let resolve!: (value: Response) => void;
  const result = new Promise<Response>((done) => {
    resolve = done;
  });

  const fetchMock = vi
    .fn<typeof globalThis.fetch>()
    .mockReturnValueOnce(result)
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  const ready = vi.fn();
  const controller = connectRemoteController(ready, vi.fn());
  controller.close();
  resolve(Response.json({ id: "late" }));
  await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/controller/release");
  expect(ready).not.toHaveBeenCalled();
});

it("explains when a proxy returns a sign-in page instead of a controller", async () => {
  setRemoteMode(true);
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(
        new Response("<h1>Sign in</h1>", { headers: { "content-type": "text/html" } }),
      ),
  );
  const lost = vi.fn();
  const controller = connectRemoteController(vi.fn(), lost);
  try {
    await vi.waitFor(() =>
      expect(lost).toHaveBeenCalledWith(
        "The backend did not return a controller. A proxy may require sign-in; sign in and reconnect.",
      ),
    );
  } finally {
    controller.close();
  }
});

it("explains possible browser policy and network causes when the backend cannot be reached", async () => {
  setRemoteMode(true);
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("Failed")),
  );
  const lost = vi.fn();
  const controller = connectRemoteController(vi.fn(), lost);
  try {
    await vi.waitFor(() =>
      expect(lost).toHaveBeenCalledWith(
        expect.stringContaining(
          "Browsers may block HTTPS-to-HTTP requests or cross-site proxy cookies.",
        ),
      ),
    );
  } finally {
    controller.close();
  }
});

it.each([401, 403])("reports an HTTP %i access refusal with relevant checks", async (status) => {
  setRemoteMode(true);
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("", { status })),
  );
  const lost = vi.fn();
  const controller = connectRemoteController(vi.fn(), lost);
  try {
    await vi.waitFor(() =>
      expect(lost).toHaveBeenCalledWith(
        `Backend access was refused (HTTP ${status}). Check proxy sign-in and allowed browser origins.`,
      ),
    );
  } finally {
    controller.close();
  }
});
