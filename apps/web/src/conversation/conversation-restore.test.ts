import { afterEach, expect, it, vi } from "vite-plus/test";
import { restoreConversation } from "./conversation-restore";

vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

it("restores the saved conversation by its session file", async () => {
  const saved = {
    cwd: "C:\\project",
    sessionFile: "C:\\project\\session.jsonl",
    persistence: "persisted",
    draft: "draft",
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ selection: saved }))
    .mockResolvedValueOnce(Response.json({ sessionId: "session" }))
    .mockResolvedValueOnce(Response.json({ selection: saved }));
  vi.stubGlobal("fetch", fetch);
  const setUsable = vi.fn();
  const setError = vi.fn();

  await restoreConversation({
    current: null,
    active: () => true,
    select: vi.fn(),
    setUsable,
    setError,
    setLoading: vi.fn(),
    prepareReplacement: vi.fn().mockResolvedValue(undefined),
  });

  expect(fetch.mock.calls[1]?.[1]?.body).toBe(
    JSON.stringify({ cwd: saved.cwd, sessionFile: saved.sessionFile }),
  );
  expect(setUsable).toHaveBeenCalledWith(true);
  expect(setError).not.toHaveBeenCalled();
});

it("rejects a different identity when restoring persisted history", async () => {
  const saved = {
    cwd: "C:\\project",
    sessionFile: "C:\\project\\session.jsonl",
    persistence: "persisted",
    draft: "",
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ selection: saved }))
      .mockResolvedValueOnce(Response.json({ sessionId: "other" }))
      .mockResolvedValueOnce(
        Response.json({ selection: { ...saved, sessionFile: "C:\\project\\other.jsonl" } }),
      ),
  );
  const select = vi.fn();
  const setError = vi.fn();
  const setUsable = vi.fn();
  await restoreConversation({
    current: null,
    active: () => true,
    select,
    setUsable,
    setError,
    setLoading: vi.fn(),
    prepareReplacement: vi.fn().mockResolvedValue(undefined),
  });
  expect(select).toHaveBeenCalledOnce();
  expect(setError).toHaveBeenCalledWith("A different conversation was selected while restoring.");
  expect(setUsable).not.toHaveBeenCalledWith(true);
});

it("reopens this frontend's selected conversation instead of another frontend's selection", async () => {
  const local = {
    cwd: "C:\\project",
    sessionFile: "C:\\project\\first.jsonl",
    persistence: "persisted" as const,
    draft: "",
  };
  const other = { ...local, sessionFile: "C:\\project\\second.jsonl" };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ selection: other }))
    .mockResolvedValueOnce(Response.json({ sessionId: "first" }))
    .mockResolvedValueOnce(Response.json({ selection: local }));
  vi.stubGlobal("fetch", fetch);
  const select = vi.fn();
  const setError = vi.fn();
  const setUsable = vi.fn();
  await restoreConversation({
    current: null,
    active: () => true,
    localSelection: () => local,
    select,
    setUsable,
    setError,
    setLoading: vi.fn(),
    prepareReplacement: vi.fn().mockResolvedValue(undefined),
  });
  expect(fetch.mock.calls[1]?.[1]?.body).toBe(
    JSON.stringify({ cwd: local.cwd, sessionFile: local.sessionFile }),
  );
  expect(select).toHaveBeenLastCalledWith(local, undefined);
  expect(setUsable).toHaveBeenCalledWith(true);
  expect(setError).not.toHaveBeenCalled();
});

it("reports a local selection read failure without opening another conversation", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const setError = vi.fn();
  await restoreConversation({
    current: null,
    active: () => true,
    localSelection: () => {
      throw new Error("Storage unavailable");
    },
    select: vi.fn(),
    setUsable: vi.fn(),
    setError,
    setLoading: vi.fn(),
    prepareReplacement: vi.fn().mockResolvedValue(undefined),
  });
  expect(setError).toHaveBeenCalledWith("Storage unavailable");
  expect(fetch).not.toHaveBeenCalled();
});
