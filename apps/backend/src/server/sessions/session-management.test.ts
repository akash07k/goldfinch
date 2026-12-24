import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { appendFile, link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  parseSessionEntries,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateSelectionResponse } from "contracts";
import { assertRetainedHistory } from "../../pi/sessions/manager";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { waitFor, within } from "../../test-support/wait";
import { createFoundationHandler } from "../foundation";
import { beginSessionDeletion } from "./session-routes";

afterEach(cleanupFixtures);

function handler(root: string, errors: Error[]) {
  return createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected settings action");
    },
    root,
    async () => {
      throw new Error("Unexpected settings action");
    },
    async () => {
      throw new Error("Unexpected settings action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
}

async function deletePrepared(
  app: ReturnType<typeof handler>,
  identity: { cwd: string; sessionFile: string; sessionId: string },
) {
  const post = (body: object) =>
    app.app.request("http://127.0.0.1:1234/api/conversation/deletion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const prepared = await post({ action: "prepare", ...identity });
  if (prepared.status !== 202) return prepared;
  const { token } = (await prepared.json()) as { token: string };
  await waitFor(
    () => app.conversation.deletionStatus(token).status !== "pending",
    "the deletion shutdown",
  );
  expect(app.conversation.deletionStatus(token).status).toBe("ready");
  return post({ action: "delete-permanently", ...identity, token });
}

it("manages session history without deleting retained runtimes", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  first.appendMessage({ role: "user", content: "first history", timestamp: Date.now() });
  second.appendMessage({ role: "user", content: "second history", timestamp: Date.now() });
  const errors: Error[] = [];
  const app = handler(root, errors);
  const post = (path: string, value: unknown) =>
    app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  try {
    const firstFile = first.getSessionFile()!;
    const secondFile = second.getSessionFile()!;
    expect((await post("rename", { cwd, sessionFile: secondFile, name: "Unopened" })).status).toBe(
      200,
    );
    expect(SessionManager.open(secondFile, undefined, cwd).getSessionName()).toBe("Unopened");
    expect(
      (await post("rename", { cwd: root, sessionFile: secondFile, name: "Wrong folder" })).status,
    ).toBe(422);
    expect(SessionManager.open(secondFile, undefined, cwd).getSessionName()).toBe("Unopened");
    const identity = { cwd, sessionFile: secondFile, sessionId: second.getSessionId() };
    expect(() => beginSessionDeletion(app.conversation, true, identity)).toThrow(/opening/i);
    expect(() =>
      beginSessionDeletion(app.conversation, false, { ...identity, sessionId: "wrong" }),
    ).toThrow(/identity/i);
    const openingGuard = beginSessionDeletion(app.conversation, app.isPreparing(), identity);
    expect((await post("open", { cwd, sessionFile: secondFile })).status).toBe(422);
    const blockedSelection = await app.app.request(
      "http://127.0.0.1:1234/api/conversation/selection",
    );
    expect(validateSelectionResponse(await blockedSelection.json()).selection).toBeNull();
    app.conversation.finishDeletion(openingGuard);
    expect((await post("open", { cwd, sessionFile: firstFile })).status).toBe(202);
    await waitFor(() => {
      const session = app.conversation.snapshot().session;
      if (session?.status === "failed") throw new Error(JSON.stringify(session.diagnostics));
      return session?.status === "ready";
    }, "Pi");
    const sessionId = app.conversation.snapshot().session!.sessionId;
    const firstDelete = { cwd, sessionFile: firstFile, sessionId };
    expect((await post("delete", firstDelete)).status).toBe(404);
    expect(() => beginSessionDeletion(app.conversation, app.isPreparing(), firstDelete)).toThrow(
      /retained/i,
    );
    const retainedAlias = join(root, "first-alias.jsonl");
    await link(firstFile, retainedAlias);
    expect(() =>
      beginSessionDeletion(app.conversation, app.isPreparing(), {
        ...firstDelete,
        sessionFile: retainedAlias,
      }),
    ).toThrow(/retained/i);
    expect(await Bun.file(retainedAlias).exists()).toBe(true);
    await unlink(retainedAlias);
    expect(await Bun.file(firstFile).exists()).toBe(true);
    expect((await post("rename", { cwd, sessionFile: firstFile, name: "Retained" })).status).toBe(
      200,
    );
    const retained = app.conversation.retainedManager(cwd, firstFile);
    expect(retained?.getSessionName()).toBe("Retained");
    const reopened = SessionManager.open(firstFile, undefined, cwd);
    expect(reopened.getSessionName()).toBe("Retained");
    expect(
      reopened
        .getEntries()
        .some(
          (entry) =>
            entry.type === "message" &&
            entry.message.role === "user" &&
            entry.message.content === "first history",
        ),
    ).toBe(true);
    expect((await post("rename", { cwd, sessionFile: firstFile, name: 7 })).status).toBe(400);
    const savedContents = await readFile(firstFile);
    await unlink(firstFile);
    try {
      expect((await post("rename", { cwd, sessionFile: firstFile, name: "Lost" })).status).toBe(
        422,
      );
      expect((await post("prompt", { sessionId, text: "Must not send" })).status).toBe(409);
      expect((await post("open", { cwd, sessionFile: firstFile })).status).toBe(422);
      expect(app.conversation.retainedConflicts()).toEqual([
        expect.objectContaining({ path: firstFile, kind: "external-change" }),
      ]);
      expect(await Bun.file(firstFile).exists()).toBe(false);
    } finally {
      await writeFile(firstFile, savedContents);
    }
    const lines = savedContents.toString("utf8").split("\n");
    const header = JSON.parse(lines[0]!);
    lines[0] = JSON.stringify({ ...header, timestamp: "2001-01-01T00:00:00.000Z" });
    await writeFile(firstFile, lines.join("\n"));
    try {
      expect((await post("prompt", { sessionId, text: "Must not send" })).status).toBe(409);
      expect(app.conversation.retainedConflicts()).toHaveLength(1);
    } finally {
      await writeFile(firstFile, savedContents);
    }
    const external = SessionManager.open(firstFile, undefined, cwd);
    external.appendSessionInfo("Changed externally");
    const externalContents = await readFile(firstFile);
    try {
      const response = await post("rename", { cwd, sessionFile: firstFile, name: "Conflict" });
      expect(response.status).toBe(422);
      expect(await response.text()).toContain("Restart before reopening");
      expect(() => app.conversation.prepareDeletion(firstFile, sessionId)).toThrow(
        /Restart before reopening/,
      );
      expect(app.conversation.snapshot().session?.status).toBe("ready");
      expect((await post("prompt", { sessionId, text: "Must not send" })).status).toBe(409);
      expect((await post("open", { cwd, sessionFile: firstFile })).status).toBe(422);
      expect(await readFile(firstFile)).toEqual(externalContents);
    } finally {
      await writeFile(firstFile, savedContents);
    }
    const selection = await app.app.request("http://127.0.0.1:1234/api/conversation/selection");
    expect(validateSelectionResponse(await selection.json()).selection?.draft).toBe("");
    expect(app.conversation.retainedConflicts()).toEqual([]);
    const secondDelete = {
      cwd,
      sessionFile: secondFile,
      sessionId: second.getSessionId(),
    };
    const deletion = beginSessionDeletion(app.conversation, app.isPreparing(), identity);
    const alias = join(root, "second-alias.jsonl");
    await link(secondFile, alias);
    expect((await post("deletion", { action: "prepare", ...secondDelete })).status).toBe(422);
    expect((await post("rename", { cwd, sessionFile: secondFile, name: "Blocked" })).status).toBe(
      422,
    );
    expect((await post("rename", { cwd, sessionFile: alias, name: "Blocked alias" })).status).toBe(
      422,
    );
    expect(
      (await post("deletion", { action: "prepare", ...secondDelete, sessionFile: alias })).status,
    ).toBe(422);
    expect(await Bun.file(secondFile).exists()).toBe(true);
    app.conversation.finishDeletion(deletion);
    await unlink(alias);
    expect((await post("deletion", { action: "recycle", ...secondDelete })).status).toBe(400);
    expect((await post("deletion", { action: "prepare", ...secondDelete, sessionId })).status).toBe(
      422,
    );
    expect((await post("deletion", { action: "prepare", ...secondDelete, cwd: root })).status).toBe(
      422,
    );
    expect(await Bun.file(secondFile).exists()).toBe(true);
    app.conversation.prepareQuit();
    expect((await post("deletion", { action: "prepare", ...secondDelete })).status).toBe(422);
    expect(await Bun.file(secondFile).exists()).toBe(true);
    app.conversation.cancelQuit();
    expect((await deletePrepared(app, secondDelete)).status).toBe(200);
    expect(await Bun.file(secondFile).exists()).toBe(false);
    expect((await deletePrepared(app, secondDelete)).status).toBe(422);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
  const restarted = handler(root, errors);
  try {
    const response = await deletePrepared(restarted, {
      cwd,
      sessionFile: first.getSessionFile()!,
      sessionId: first.getSessionId(),
    });
    expect(response.status).toBe(200);
    expect(await Bun.file(first.getSessionFile()!).exists()).toBe(false);
    const selection = await restarted.app.request(
      "http://127.0.0.1:1234/api/conversation/selection",
    );
    expect(validateSelectionResponse(await selection.json()).selection).toBeNull();
  } finally {
    await restarted.close();
  }
  expect(errors).toEqual([]);
});

it("detects removal of a retained file even when it contains no messages", async () => {
  const { root, cwd } = await fixture(false);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const file = manager.getSessionFile()!;
  await mkdir(manager.getSessionDir(), { recursive: true });
  await writeFile(file, `${JSON.stringify(manager.getHeader())}\n`);
  const retained = SessionManager.open(file, undefined, cwd);
  expect(() => assertRetainedHistory({ parseSessionEntries }, retained, true)).not.toThrow();
  await appendFile(file, '{"type":');
  expect(() => assertRetainedHistory({ parseSessionEntries }, retained, true)).toThrow(
    "Restart before reopening",
  );
  // Loading repairs the missing newline, so a reopened session passes.
  const reopened = SessionManager.open(file, undefined, cwd);
  expect(() => assertRetainedHistory({ parseSessionEntries }, reopened, true)).not.toThrow();
  await unlink(file);
  expect(() => assertRetainedHistory({ parseSessionEntries }, retained, true)).toThrow(
    "Restart before reopening",
  );
  expect(await Bun.file(file).exists()).toBe(false);
});

it("allows a pending retained-session shutdown to be dismissed without deleting", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const target = SessionManager.create(cwd, join(root, "target"));
  const other = SessionManager.create(cwd, join(root, "other"));
  target.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  other.appendMessage({ role: "user", content: "other history", timestamp: Date.now() });
  const sessionFile = target.getSessionFile()!;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  Reflect.set(globalThis, "__goldfinchRouteDeletion", { entered, release });
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_shutdown", async () => {
      globalThis.__goldfinchRouteDeletion.entered.resolve();
      await globalThis.__goldfinchRouteDeletion.release.promise;
    });`,
  );
  const app = handler(root, []);
  const post = (path: string, value: unknown) =>
    app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  try {
    expect((await post("open", { cwd, sessionFile })).status).toBe(202);
    await waitFor(() => app.conversation.snapshot().session?.status === "ready", "the Pi session");
    expect(app.conversation.snapshot().session?.status).toBe("ready");
    const identity = { cwd, sessionFile, sessionId: target.getSessionId() };
    expect(
      (await post("deletion", { action: "prepare", ...identity, sessionId: "wrong" })).status,
    ).toBe(422);
    expect((await post("deletion", { action: "prepare", ...identity, extra: true })).status).toBe(
      400,
    );
    const response = await post("deletion", { action: "prepare", ...identity });
    expect(response.status).toBe(202);
    const { token } = (await response.json()) as { token: string };
    await entered.promise;
    expect(await (await post("deletion", { action: "status", token })).json()).toEqual({
      status: "pending",
    });
    expect(app.conversation.hasPendingDeletionShutdown()).toBe(true);
    expect((await post("open", { cwd, sessionFile })).status).toBe(422);
    expect((await post("draft", { sessionFile, draft: "blocked" })).status).toBe(404);
    expect((await post("open", { cwd, sessionFile: other.getSessionFile() })).status).toBe(202);
    expect((await post("deletion", { action: "dismiss", token })).status).toBe(200);
    expect((await post("deletion", { action: "status", token })).status).toBe(422);
    expect(app.conversation.hasPendingDeletionShutdown()).toBe(true);
    release.resolve();
    await waitFor(
      () => app.conversation.snapshot().background?.some((entry) => entry.status === "closed"),
      "the background session to close",
    );
    expect(app.conversation.snapshot().background).toContainEqual(
      expect.objectContaining({ sessionId: target.getSessionId(), status: "closed" }),
    );
    expect(app.conversation.hasPendingDeletionShutdown()).toBe(false);
    expect(await Bun.file(sessionFile).exists()).toBe(true);
    expect((await post("open", { cwd, sessionFile })).status).toBe(202);
  } finally {
    release.resolve();
    await app.close();
    Reflect.deleteProperty(globalThis, "__goldfinchRouteDeletion");
  }
});

it("begins other session shutdowns while a dismissed deletion handler is pending", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const target = SessionManager.create(cwd, join(root, "target"));
  const other = SessionManager.create(cwd, join(root, "other"));
  target.appendMessage({ role: "user", content: "target", timestamp: Date.now() });
  other.appendMessage({ role: "user", content: "other", timestamp: Date.now() });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const otherShutdown = Promise.withResolvers<void>();
  const probe = { entered, release, otherShutdown, targetId: target.getSessionId(), calls: 0 };
  Reflect.set(globalThis, "__goldfinchQuitDeletion", probe);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_shutdown", async (_event, ctx) => {
      const probe = globalThis.__goldfinchQuitDeletion;
      if (ctx.sessionManager.getSessionId() === probe.targetId) {
        probe.calls++;
        probe.entered.resolve();
        await probe.release.promise;
      } else probe.otherShutdown.resolve();
    });`,
  );
  const app = handler(root, []);
  const post = (value: unknown) =>
    app.app.request("http://127.0.0.1:1234/api/conversation/deletion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  let closing: Promise<void> | undefined;
  try {
    const targetFile = target.getSessionFile()!;
    await app.conversation.open(target);
    const response = await post({
      action: "prepare",
      cwd,
      sessionFile: targetFile,
      sessionId: target.getSessionId(),
    });
    expect(response.status).toBe(202);
    const { token } = (await response.json()) as { token: string };
    await entered.promise;
    await app.conversation.open(other);
    expect((await post({ action: "dismiss", token })).status).toBe(200);
    let finished = false;
    closing = app.close().then(() => {
      finished = true;
    });
    await within(otherShutdown.promise, "the other session to begin shutdown");
    expect(probe.calls).toBe(1);
    expect(finished).toBe(false);
    release.resolve();
    await closing;
    expect(probe.calls).toBe(1);
    expect(await Bun.file(targetFile).exists()).toBe(true);
  } finally {
    release.resolve();
    await (closing ?? app.close());
    Reflect.deleteProperty(globalThis, "__goldfinchQuitDeletion");
  }
});

it.each(["identity", "quit"] as const)(
  "does not claim a prepared deletion after %s",
  async (change) => {
    const { root, cwd } = await fixture(false);
    const manager = SessionManager.create(cwd, join(root, "sessions"));
    const sessionFile = manager.getSessionFile()!;
    const identity = { cwd, sessionFile, sessionId: manager.getSessionId() };
    manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
    const app = handler(root, []);
    const token = app.conversation.prepareDeletion(sessionFile, identity.sessionId);
    let preparingQuit = false;
    try {
      if (change === "identity") {
        const contents = (await readFile(sessionFile, "utf8")).split("\n");
        contents[0] = JSON.stringify({
          ...JSON.parse(contents[0]!),
          id: "different-session",
        });
        await writeFile(sessionFile, contents.join("\n"));
      } else if (change === "quit") {
        app.conversation.prepareQuit();
        preparingQuit = true;
      }
      await rejects(app.claimDeletion({ ...identity, token }));
      expect(await Bun.file(sessionFile).exists()).toBe(true);
      if (preparingQuit) {
        app.conversation.cancelQuit();
        preparingQuit = false;
      }
      app.conversation.dismissDeletion(token);
    } finally {
      if (preparingQuit) app.conversation.cancelQuit();
      await app.close();
    }
  },
);

it("rechecks retained history after the deletion shutdown", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  const sessionFile = manager.getSessionFile()!;
  const identity = { cwd, sessionFile, sessionId: manager.getSessionId() };
  const app = handler(root, []);
  try {
    const response = await app.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, sessionFile }),
    });
    expect(response.status).toBe(202);
    await waitFor(() => app.conversation.snapshot().session?.status === "ready", "the Pi session");
    expect(app.conversation.snapshot().session?.status).toBe("ready");
    const token = app.conversation.prepareDeletion(sessionFile, identity.sessionId);
    await waitFor(
      () => app.conversation.deletionStatus(token).status !== "pending",
      "the deletion shutdown",
    );
    expect(app.conversation.deletionStatus(token).status).toBe("ready");
    SessionManager.open(sessionFile, undefined, cwd).appendSessionInfo("Changed externally");
    const changed = await readFile(sessionFile);
    await rejects(app.claimDeletion({ ...identity, token }), /Restart before reopening/);
    expect(await readFile(sessionFile)).toEqual(changed);
    expect(app.conversation.hasRetained(identity.sessionId)).toBe(true);
  } finally {
    await app.close();
  }
});
