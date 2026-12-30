import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, readFile, rmdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateSelectionResponse } from "contracts";
import { loadSelection, saveSelection } from "../../pi/legacy-selection-test-fixture";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { waitFor } from "../../test-support/wait";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

function handler(dataRoot: string) {
  const errors: Error[] = [];
  const instance = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected debug action");
    },
    dataRoot,
    async () => {
      throw new Error("Unexpected composer action");
    },
    async () => {
      throw new Error("Unexpected session roots action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
  const open = (cwd: string, sessionFile?: string, name?: string) =>
    instance.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, sessionFile, name }),
    });
  return { instance, errors, open };
}

function waitReady(instance: ReturnType<typeof createFoundationHandler>) {
  return waitFor(() => {
    const session = instance.conversation.snapshot().session;
    if (session?.status === "failed") throw new Error(JSON.stringify(session.diagnostics));
    return session?.status === "ready" ? session : undefined;
  }, "the Pi session");
}

it("opens a named new session without changing the retained source", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const app = handler(root);
  try {
    expect((await app.open(cwd)).status).toBe(202);
    const source = await waitReady(app.instance);
    expect((await app.open(cwd, undefined, "A new conversation")).status).toBe(202);
    const destination = await waitReady(app.instance);
    expect(destination.sessionId).not.toBe(source.sessionId);
    expect(destination.cwd).toBe(cwd);
    expect(destination.name).toBe("A new conversation");
    expect(app.instance.conversation.snapshot(source.sessionId).session?.status).toBe("ready");
    expect((await app.open(cwd, destination.sessionFile, "Not a new session")).status).toBe(400);
  } finally {
    await app.instance.close();
  }
});

it("creates separate folder-free chats and keeps workspace sessions unchanged", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const app = handler(root);
  const newChat = () =>
    app.instance.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat: true }),
    });
  try {
    expect((await newChat()).status).toBe(202);
    const first = await waitReady(app.instance);
    expect(first.kind).toBe("chat");
    expect((await stat(first.cwd)).isDirectory()).toBe(true);
    expect((await newChat()).status).toBe(202);
    const second = await waitReady(app.instance);
    expect(second.kind).toBe("chat");
    expect(second.cwd).not.toBe(first.cwd);
    expect((await app.open(cwd)).status).toBe(202);
    expect((await waitReady(app.instance)).kind).toBeUndefined();
    expect((await newChat()).status).toBe(202);
  } finally {
    await app.instance.close();
  }
});

it("reopens a saved chat and reports a missing workspace without recreating it", async () => {
  const { root } = await fixture();
  const app = handler(root);
  const chatCwd = join(root, "chats", "5317a5a9-384b-4e16-851a-7b39d3edfc80");
  await mkdir(chatCwd, { recursive: true });
  const saved = SessionManager.create(chatCwd);
  saved.appendMessage({ role: "user", content: "Remember this", timestamp: Date.now() });
  const sessionFile = saved.getSessionFile()!;
  try {
    expect((await app.open(chatCwd, sessionFile)).status).toBe(202);
    expect((await waitReady(app.instance)).kind).toBe("chat");
  } finally {
    await app.instance.close();
  }
  await rmdir(chatCwd);
  const reopened = handler(root);
  try {
    const response = await reopened.open(chatCwd, sessionFile);
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("chat workspace is missing");
    expect(await Bun.file(sessionFile).exists()).toBe(true);
    await expect(stat(chatCwd)).rejects.toThrow();
  } finally {
    await reopened.instance.close();
  }
});

it.each(["dismiss", "windows-cancel"] as const)(
  "reopens a retained session after %s without changing its saved draft",
  async (outcome) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd, join(root, "target"));
    manager.appendMessage({ role: "user", content: "History", timestamp: Date.now() });
    const sessionFile = manager.getSessionFile()!;
    await saveSelection(root, { cwd, sessionFile, persistence: "persisted", draft: "keep me" });
    const app = handler(root);
    try {
      expect((await app.open(cwd, sessionFile)).status).toBe(202);
      await waitReady(app.instance);
      const token = app.instance.conversation.prepareDeletion(sessionFile, manager.getSessionId());
      await waitFor(
        () => app.instance.conversation.deletionStatus(token).status !== "pending",
        "the deletion shutdown",
      );
      expect(app.instance.conversation.deletionStatus(token)).toEqual({ status: "ready" });
      expect(app.instance.conversation.snapshot().session?.status).toBe("closed");
      if (outcome === "dismiss") {
        app.instance.conversation.dismissDeletion(token);
      } else {
        await app.instance.claimDeletion({
          cwd,
          sessionFile,
          sessionId: manager.getSessionId(),
          token,
        });
        app.instance.conversation.finishDeletion(token);
      }
      expect(await Bun.file(sessionFile).exists()).toBe(true);
      expect((await app.open(cwd, sessionFile)).status).toBe(202);
      expect((await waitReady(app.instance)).sessionId).toBe(manager.getSessionId());
      expect((await loadSelection(root))?.draft).toBe("keep me");
    } finally {
      await app.instance.close();
    }
  },
);

it("reports missing requested history without changing legacy data", async () => {
  const { root, cwd } = await fixture();
  const saved = {
    cwd,
    sessionFile: join(root, "missing.jsonl"),
    persistence: "uncertain" as const,
    draft: "keep me",
  };
  await saveSelection(root, saved);
  const app = handler(root);
  try {
    const response = await app.open(cwd, saved.sessionFile);
    expect(response.status).toBe(422);
    expect(app.instance.conversation.snapshot().session).toBeNull();
    expect(await loadSelection(root)).toEqual(saved);
  } finally {
    await app.instance.close();
  }
});

it("ignores an invalid legacy selection without overwriting it", async () => {
  const { root } = await fixture();
  const path = join(root, "conversation.json");
  await writeFile(path, "invalid saved data");
  const app = handler(root);
  try {
    const response = await app.instance.app.request(
      "http://127.0.0.1:1234/api/conversation/selection",
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ selection: null });
    expect(await readFile(path, "utf8")).toBe("invalid saved data");
    expect(app.errors).toHaveLength(0);
  } finally {
    await app.instance.close();
  }
});

it("reports a visit storage failure after opening a session", async () => {
  const { root, cwd } = await fixture();
  const app = handler(join(root, "missing-directory"));
  try {
    const response = await app.open(cwd);
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("The session is open");
    expect(app.instance.conversation.snapshot().session).not.toBeNull();
  } finally {
    await app.instance.close();
  }
});

it("reports a removed session during shutdown instead of recording it as empty", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd);
  manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  const sessionFile = manager.getSessionFile()!;
  await saveSelection(root, { cwd, sessionFile, persistence: "persisted", draft: "keep me" });
  const app = handler(root);
  let closing: Promise<void> | undefined;
  try {
    expect((await app.open(cwd, sessionFile)).status).toBe(202);
    await waitReady(app.instance);
    await Bun.file(sessionFile).delete();
    closing = app.instance.close();
    await rejects(closing, /session/i);
  } finally {
    if (!closing) await app.instance.close();
  }
  const saved = (await loadSelection(root))!;
  expect(saved.persistence).toBe("persisted");
  expect(saved.draft).toBe("keep me");
});

it("rejects externally changed retained history without changing the selected session", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  first.appendMessage({ role: "user", content: "first history", timestamp: Date.now() });
  second.appendMessage({ role: "user", content: "second history", timestamp: Date.now() });
  const firstFile = first.getSessionFile()!;
  const secondFile = second.getSessionFile()!;
  await saveSelection(root, {
    cwd,
    sessionFile: firstFile,
    persistence: "persisted",
    draft: "first draft",
  });
  const app = handler(root);
  try {
    expect((await app.open(cwd, firstFile)).status).toBe(202);
    expect((await waitReady(app.instance)).sessionId).toBe(first.getSessionId());
    expect((await app.open(cwd, secondFile)).status).toBe(202);
    expect((await waitReady(app.instance)).sessionId).toBe(second.getSessionId());
    const beforeExternalChange = await readFile(firstFile);
    SessionManager.open(firstFile, undefined, cwd).appendSessionInfo("Externally changed");
    try {
      expect((await app.open(cwd, firstFile)).status).toBe(422);
      expect(app.instance.conversation.snapshot().session?.sessionId).toBe(second.getSessionId());
      expect(await loadSelection(root)).toMatchObject({
        sessionFile: firstFile,
        draft: "first draft",
      });
    } finally {
      await writeFile(firstFile, beforeExternalChange);
    }
    expect((await app.open(cwd, firstFile)).status).toBe(202);
    expect((await waitReady(app.instance)).sessionId).toBe(first.getSessionId());
    expect((await app.open(cwd, secondFile)).status).toBe(202);
    expect((await waitReady(app.instance)).sessionId).toBe(second.getSessionId());
  } finally {
    await app.instance.close();
  }
  expect(app.errors).toEqual([]);
  expect(await loadSelection(root)).toMatchObject({
    sessionFile: firstFile,
    persistence: "persisted",
    draft: "first draft",
  });
});

it("revisits a retained never-sent session without creating a Pi history file", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const app = handler(root);
  try {
    expect((await app.open(cwd)).status).toBe(202);
    const first = await waitReady(app.instance);
    const firstFile = first.sessionFile;
    if (!firstFile) throw new Error("Missing session file path");
    expect((await app.open(cwd)).status).toBe(202);
    const second = await waitReady(app.instance);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect((await app.open(cwd, firstFile)).status).toBe(202);
    expect((await waitReady(app.instance)).sessionId).toBe(first.sessionId);
    expect(await Bun.file(firstFile).exists()).toBe(false);
  } finally {
    await app.instance.close();
  }
  expect(app.errors).toEqual([]);
});

it("does not recreate a never-sent session after restart", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const saved = SessionManager.create(cwd, join(root, "saved"));
  saved.appendMessage({ role: "user", content: "saved", timestamp: Date.now() });
  const app = handler(root);
  let firstFile = "";
  try {
    expect((await app.open(cwd)).status).toBe(202);
    const first = await waitReady(app.instance);
    if (!first.sessionFile) throw new Error("Missing session file path");
    firstFile = first.sessionFile;
    expect((await app.open(cwd, saved.getSessionFile()!)).status).toBe(202);
    expect((await waitReady(app.instance)).sessionId).toBe(saved.getSessionId());
  } finally {
    await app.instance.close();
  }
  expect(await Bun.file(firstFile).exists()).toBe(false);
  const second = handler(root);
  try {
    expect(second.instance.conversation.snapshot().session).toBeNull();
    expect((await second.open(cwd, firstFile)).status).toBe(422);
    expect(await Bun.file(firstFile).exists()).toBe(false);
  } finally {
    await second.instance.close();
  }
  expect(app.errors).toEqual([]);
  expect(second.errors).toEqual([]);
});

it("leaves frontend draft counting to the client and preserves state when Quit is canceled", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const app = handler(root);
  try {
    expect((await app.open(cwd)).status).toBe(202);
    const first = await waitReady(app.instance);
    expect((await app.open(cwd)).status).toBe(202);
    await waitReady(app.instance);
    expect(app.instance.conversation.prepareQuit()).toEqual([]);
    await expect(app.instance.prepareDraftQuit()).resolves.toBeUndefined();
    app.instance.conversation.cancelQuit();
    expect((await app.open(cwd, first.sessionFile!)).status).toBe(202);
    expect((await waitReady(app.instance)).sessionId).toBe(first.sessionId);
  } finally {
    await app.instance.close();
  }
});

it("blocks the Quit draft check if retained history has disappeared", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const saved = SessionManager.create(cwd, join(root, "saved"));
  saved.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  const savedFile = saved.getSessionFile()!;
  await saveSelection(root, { cwd, sessionFile: savedFile, persistence: "persisted", draft: "" });
  const app = handler(root);
  const history = await readFile(savedFile);
  try {
    expect((await app.open(cwd, savedFile)).status).toBe(202);
    await waitReady(app.instance);
    expect((await app.open(cwd)).status).toBe(202);
    await waitReady(app.instance);
    await Bun.file(savedFile).delete();
    expect(app.instance.conversation.prepareQuit()).toEqual([]);
    await rejects(app.instance.prepareDraftQuit(), /retained session file/i);
    app.instance.conversation.cancelQuit();
  } finally {
    await writeFile(savedFile, history);
    await app.instance.close();
  }
});

it("keeps a canceled startup selected and preserves the previous session", async () => {
  const { root, cwd, agentDir } = await fixture();
  const otherCwd = join(root, "other-project");
  await mkdir(join(otherCwd, ".pi", "extensions"), { recursive: true });
  await writeFile(join(otherCwd, ".pi", "extensions", "fixture.js"), "export default () => {};");
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(otherCwd, join(root, "second"));
  first.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
  second.appendMessage({ role: "user", content: "second", timestamp: Date.now() });
  await saveSelection(root, {
    cwd,
    sessionFile: first.getSessionFile()!,
    persistence: "persisted",
    draft: "first draft",
  });
  const app = handler(root);
  try {
    expect((await app.open(cwd, first.getSessionFile()!)).status).toBe(202);
    await waitReady(app.instance);
    expect((await app.open(otherCwd, second.getSessionFile()!)).status).toBe(202);
    const input = await waitFor(
      () => app.instance.conversation.snapshot().session?.inputs[0],
      "the trust request",
    );
    const response = await app.instance.app.request(
      "http://127.0.0.1:1234/api/conversation/input",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: input.sessionId, id: input.id, value: null }),
      },
    );
    expect(response.status).toBe(200);
    await waitFor(
      () => app.instance.conversation.snapshot().session?.status === "failed",
      "the canceled startup",
    );
    expect(app.instance.conversation.snapshot().session).toMatchObject({
      sessionId: second.getSessionId(),
      status: "failed",
      diagnostics: [{ type: "error", message: "Session startup was canceled." }],
    });
    expect(() =>
      app.instance.conversation.renameRetained(otherCwd, second.getSessionFile()!, "Renamed"),
    ).toThrow("The session failed to start. Reopen it before renaming.");
    const selection = await app.instance.app.request(
      "http://127.0.0.1:1234/api/conversation/selection",
    );
    expect(validateSelectionResponse(await selection.json()).selection?.sessionFile).toBe(
      second.getSessionFile(),
    );
    expect(app.instance.conversation.snapshot().background).toContainEqual(
      expect.objectContaining({ sessionId: first.getSessionId() }),
    );
    expect((await app.open(cwd, first.getSessionFile()!)).status).toBe(202);
    expect((await waitReady(app.instance)).sessionId).toBe(first.getSessionId());
    expect((await loadSelection(root))?.draft).toBe("first draft");
  } finally {
    await app.instance.close();
  }
});

it("keeps background startup cancellation with its own session", async () => {
  const { root, cwd, agentDir } = await fixture();
  const otherCwd = join(root, "other-project");
  await mkdir(join(otherCwd, ".pi", "extensions"), { recursive: true });
  await writeFile(join(otherCwd, ".pi", "extensions", "fixture.js"), "export default () => {};");
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(otherCwd, join(root, "second"));
  first.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
  second.appendMessage({ role: "user", content: "second", timestamp: Date.now() });
  await saveSelection(root, {
    cwd,
    sessionFile: first.getSessionFile()!,
    persistence: "persisted",
    draft: "first draft",
  });
  const app = handler(root);
  try {
    expect((await app.open(cwd, first.getSessionFile()!)).status).toBe(202);
    await waitReady(app.instance);
    expect((await app.open(otherCwd, second.getSessionFile()!)).status).toBe(202);
    const input = await waitFor(
      () => app.instance.conversation.snapshot().session?.inputs[0],
      "the trust request",
    );
    expect((await app.open(cwd, first.getSessionFile()!)).status).toBe(202);
    const response = await app.instance.app.request(
      "http://127.0.0.1:1234/api/conversation/input",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: input.sessionId, id: input.id, value: null }),
      },
    );
    expect(response.status).toBe(200);
    await waitFor(
      () => app.instance.conversation.snapshot().background?.[0]?.status === "failed",
      "the background startup cancellation",
    );
    const state = app.instance.conversation.snapshot();
    expect(state.session?.sessionId).toBe(first.getSessionId());
    expect(state.background).toContainEqual(
      expect.objectContaining({
        sessionId: second.getSessionId(),
        status: "failed",
        diagnostics: [{ type: "error", message: "Session startup was canceled." }],
      }),
    );
    expect((await loadSelection(root))?.draft).toBe("first draft");
    expect((await app.open(otherCwd, second.getSessionFile()!)).status).toBe(202);
    expect(app.instance.conversation.snapshot().session?.status).toBe("starting");
  } finally {
    await app.instance.close();
  }
});
