import { afterEach, expect, it, vi } from "vite-plus/test";
import { defaultSettings } from "contracts";
import {
  deletePreparedSession,
  dismissSessionDeletion,
  prepareSessionDeletion,
  saveSessionRoots,
  sessionDeletionStatus,
} from "./session-discovery";

afterEach(() => vi.unstubAllGlobals());

it("sends additional roots and validates the saved settings", async () => {
  const settings = { ...defaultSettings, sessionRoots: ["C:\\sessions"] };
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(settings)));
  vi.stubGlobal("fetch", fetch);
  expect(await saveSessionRoots(["C:\\sessions"])).toEqual(settings);
  expect(fetch).toHaveBeenCalledWith(
    "/api/settings/session-roots",
    expect.objectContaining({ method: "POST", body: '{"roots":["C:\\\\sessions"]}' }),
  );
  fetch.mockResolvedValue(new Response(JSON.stringify({ sessionRoots: ["relative"] })));
  await expect(saveSessionRoots(["relative"])).rejects.toThrow();
});

it("uses the prepared deletion token and validates each response", async () => {
  const session = {
    cwd: "C:\\project",
    sessionFile: "C:\\sessions\\one.jsonl",
    sessionId: "one",
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ token: "prepared", unsaved: false })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ status: "pending" })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ status: "failed", message: "Failed" })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ status: "failed" })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ token: "" })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false })));
  vi.stubGlobal("fetch", fetch);
  expect(await prepareSessionDeletion(session)).toEqual({ token: "prepared", unsaved: false });
  expect(await sessionDeletionStatus("prepared")).toEqual({ status: "pending" });
  expect(await sessionDeletionStatus("prepared")).toEqual({ status: "failed", message: "Failed" });
  await deletePreparedSession({ ...session, token: "prepared" });
  await dismissSessionDeletion("prepared");
  expect(fetch.mock.calls.slice(0, 5).map(([, request]) => JSON.parse(request.body))).toEqual([
    { action: "prepare", ...session },
    { action: "status", token: "prepared" },
    { action: "status", token: "prepared" },
    { action: "delete-permanently", ...session, token: "prepared" },
    { action: "dismiss", token: "prepared" },
  ]);
  await expect(sessionDeletionStatus("prepared")).rejects.toThrow(
    "Invalid session deletion status",
  );
  await expect(prepareSessionDeletion(session)).rejects.toThrow(
    "Invalid session deletion preparation",
  );
  await expect(deletePreparedSession({ ...session, token: "prepared" })).rejects.toThrow(
    "Invalid conversation action result",
  );
});
