import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  loadConversationSelection,
  loadCommandArguments,
  loadSessionPaths,
  loadSessionCommands,
  loadSessionVisits,
  loadTranscriptPage,
  openConversation,
  reloadConversation,
  respondToInput,
  sendConversation,
  setHistoryLabel,
  setModelScope,
  stopConversation,
  stopConversationForHistory,
} from "./conversation";
import { HttpError } from "../platform/http";

afterEach(() => vi.unstubAllGlobals());

it("validates transcript page cursors in both directions", async () => {
  const entry = { id: "new", entry: { type: "message" } };
  const request = { sessionId: "session", anchor: "old", end: "old", limit: 2 };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ anchor: "other", entries: [] }))
      .mockResolvedValueOnce(
        Response.json({ anchor: "new", entries: [entry], end: "new", hasNewer: false }),
      )
      .mockResolvedValueOnce(Response.json({ anchor: "new", entries: [entry], hasNewer: false }))
      .mockResolvedValueOnce(
        Response.json({ anchor: "new", entries: [entry], end: "old", hasNewer: false }),
      )
      .mockResolvedValueOnce(Response.json({ anchor: "new", entries: [], hasNewer: true })),
  );
  await expect(loadTranscriptPage(request)).rejects.toThrow("another view");
  await expect(loadTranscriptPage({ ...request, direction: "newer" })).resolves.toMatchObject({
    anchor: "new",
    end: "new",
  });
  for (let index = 0; index < 3; index++)
    await expect(loadTranscriptPage({ ...request, direction: "newer" })).rejects.toThrow(
      "Invalid newer transcript page",
    );
});

it("loads paths for the requested session and rejects invalid or stale results", async () => {
  const request = { sessionId: "session", prefix: "src/" };
  const items = [{ path: "src/file.ts", directory: false }];
  const warnings = ["Cannot inspect src/broken"];
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ sessionId: "session", items, warnings }))
    .mockResolvedValueOnce(Response.json({ sessionId: "other", items, warnings: [] }))
    .mockResolvedValueOnce(
      Response.json({ sessionId: "session", items: [{ path: "src/" }], warnings: [] }),
    )
    .mockResolvedValueOnce(Response.json({ sessionId: "session", items }));
  vi.stubGlobal("fetch", fetch);
  expect(await loadSessionPaths(request)).toEqual({ items, warnings });
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/conversation/paths");
  expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(request));
  await expect(loadSessionPaths(request)).rejects.toThrow("another session");
  await expect(loadSessionPaths(request)).rejects.toThrow("Invalid path suggestions");
  await expect(loadSessionPaths(request)).rejects.toThrow("Invalid path suggestions");
});

it("loads argument suggestions and rejects stale or invalid results", async () => {
  const request = { sessionId: "session", command: "fixture", prefix: "ab" };
  const items = [{ value: "abc", label: "ABC" }];
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ sessionId: "session", items }))
    .mockResolvedValueOnce(Response.json({ sessionId: "other", items }))
    .mockResolvedValueOnce(Response.json({ sessionId: "session", items: [{ value: "abc" }] }));
  vi.stubGlobal("fetch", fetch);
  expect(await loadCommandArguments(request)).toEqual(items);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/conversation/commands/arguments");
  expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(request));
  await expect(loadCommandArguments(request)).rejects.toThrow("another session");
  await expect(loadCommandArguments(request)).rejects.toThrow(
    "Invalid command argument suggestions",
  );
});

it("loads commands for the requested session and rejects stale or invalid results", async () => {
  const commands = [{ name: "tree", source: "builtin", description: "Browse history" }];
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ sessionId: "session", commands }))
    .mockResolvedValueOnce(Response.json({ sessionId: "other", commands }))
    .mockResolvedValueOnce(Response.json({ sessionId: "session", commands: [{ name: "bad" }] }));
  vi.stubGlobal("fetch", fetch);
  expect(await loadSessionCommands("session")).toEqual({ sessionId: "session", commands });
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/conversation/commands");
  expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ sessionId: "session" }));
  await expect(loadSessionCommands("session")).rejects.toThrow("another session");
  await expect(loadSessionCommands("session")).rejects.toThrow("Invalid session commands");
});

it("offers quit only in the desktop app", async () => {
  const commands = [
    { name: "tree", source: "builtin", description: "Browse history" },
    { name: "quit", source: "builtin", description: "Quit Goldfinch" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ sessionId: "session", commands })),
  );
  const names = async () =>
    (await loadSessionCommands("session")).commands.map((command) => command.name);
  vi.stubGlobal("window", {});
  expect(await names()).toEqual(["tree"]);
  vi.stubGlobal("window", { __TAURI__: { core: { invoke: vi.fn() } } });
  expect(await names()).toEqual(["tree", "quit"]);
});

it("reads the selection and sends validated conversation actions", async () => {
  const fetch = vi
    .fn()
    .mockImplementation(async () => Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ selection: null }))
    .mockResolvedValueOnce(Response.json({ sessionId: "session" }));
  vi.stubGlobal("fetch", fetch);
  expect(await loadConversationSelection()).toBeNull();
  expect(await openConversation({ cwd: "C:\\project" })).toEqual({ sessionId: "session" });
  await respondToInput({ sessionId: "session", id: "request", value: true });
  await stopConversation("session");
  await reloadConversation("session");
  await sendConversation({ sessionId: "session", text: "hello" });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/conversation/selection",
    "/api/conversation/open",
    "/api/conversation/input",
    "/api/conversation/stop",
    "/api/conversation/reload",
    "/api/conversation/prompt",
  ]);
  expect(fetch.mock.calls[2]?.[1]?.body).toBe(
    JSON.stringify({ sessionId: "session", id: "request", value: true }),
  );
  expect(fetch.mock.calls[4]?.[1]?.body).toBe(JSON.stringify({ sessionId: "session" }));
  expect(fetch.mock.calls[5]?.[1]?.body).toBe(
    JSON.stringify({ sessionId: "session", text: "hello" }),
  );
});

it("sends a validated model-scope action", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  const request = { sessionId: "session", models: [{ provider: "p", id: "m" }], persist: true };
  await setModelScope(request);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/conversation/models/scope");
  expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(request));
});

it("returns the Stop recall receipt for history coordination", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ ok: true, stopped: true, recallId: "receipt" }));
  vi.stubGlobal("fetch", fetch);
  const request = { sessionId: "session", targetId: "entry", expectedLeafId: "leaf" };
  expect(await stopConversationForHistory(request)).toEqual({
    ok: true,
    stopped: true,
    recallId: "receipt",
  });
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/conversation/history/stop");
});

it("sends a history label and rejects a response from another session", async () => {
  const history = {
    sessionId: "session",
    leafId: null,
    latestUserMessageId: null,
    entries: [],
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(history))
    .mockResolvedValueOnce(Response.json({ ...history, sessionId: "other" }))
    .mockResolvedValueOnce(Response.json({ ...history, entries: [{ id: "incomplete" }] }));
  vi.stubGlobal("fetch", fetch);
  const request = { sessionId: "session", targetId: "entry", expectedLeafId: null, label: "label" };
  expect(await setHistoryLabel(request)).toEqual(history);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/conversation/history/label");
  expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify(request));
  await expect(setHistoryLabel(request)).rejects.toThrow("another session");
  await expect(setHistoryLabel(request)).rejects.toThrow("Invalid session history");
});

it("loads and validates session visits from the conversation endpoint", async () => {
  const visits = [{ cwd: "C:\\project", sessionFile: "C:\\session.jsonl" }];
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ visits }))
    .mockResolvedValueOnce(Response.json({ visits: [{ cwd: "C:\\project" }] }));
  vi.stubGlobal("fetch", fetch);
  expect(await loadSessionVisits()).toEqual(visits);
  expect(fetch.mock.calls[0]?.[0]).toBe("/api/conversation/visits");
  await expect(loadSessionVisits()).rejects.toThrow();
});

it("reports server errors and rejects malformed success responses", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ error: { message: "The selection changed" } }, { status: 409 }),
    )
    .mockResolvedValueOnce(Response.json({ ok: false }));
  vi.stubGlobal("fetch", fetch);
  await expect(
    respondToInput({ sessionId: "session", id: "request", value: true }),
  ).rejects.toThrow("The selection changed");
  await expect(stopConversation("session")).rejects.toThrow("Invalid conversation action result");
});

it("retains the response code and status for a confirmed prompt rejection", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json(
        {
          error: {
            code: "prompt-rejected",
            message: "Stopped prompt may be in the conversation. Check before retrying.",
          },
        },
        { status: 409 },
      ),
    ),
  );
  await expect(sendConversation({ sessionId: "session", text: "hello" })).rejects.toMatchObject({
    message: "Stopped prompt may be in the conversation. Check before retrying.",
    status: 409,
    code: "prompt-rejected",
  } satisfies Partial<HttpError>);
});
