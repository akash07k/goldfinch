import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { waitFor } from "../../test-support/wait";
import { createHandler } from "../conversation/conversation-prompt-fixture";

afterEach(cleanupFixtures);

it("reopens a usage-only session and reports its missing persisted file", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "usage.js"),
    `export default (pi) => pi.on("session_start", () => pi.appendUsage({
      kind: "fixture", provider: "fixture", model: "worker",
      usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1,
        cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 } }
    }));`,
  );
  const app = createHandler(root);
  let sessionFile!: string;
  try {
    expect((await app.post("open", { cwd })).status).toBe(202);
    const session = await waitFor(() => {
      const current = app.handler.conversation.snapshot().session;
      if (current?.status === "failed") throw new Error(JSON.stringify(current.diagnostics));
      return current?.status === "ready" ? current : undefined;
    });
    if (!session.sessionFile) throw new Error("Missing session file");
    sessionFile = session.sessionFile;
  } finally {
    await app.handler.close();
  }
  expect(
    SessionManager.open(sessionFile, undefined, cwd)
      .getEntries()
      .filter((entry) => entry.type === "usage"),
  ).toHaveLength(1);
  await unlink(sessionFile);
  const restarted = createHandler(root);
  try {
    expect((await restarted.post("open", { cwd, sessionFile })).status).toBe(422);
    expect(await Bun.file(sessionFile).exists()).toBe(false);
  } finally {
    await restarted.handler.close();
  }
});

it("preserves a background usage-only session across shutdown", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "usage.js"),
    `export default (pi) => pi.on("session_shutdown", () => pi.appendUsage({
      kind: "fixture", provider: "fixture", model: "worker",
      usage: { input: 42, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 42,
        cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 } }
    }));`,
  );
  const other = SessionManager.create(cwd, join(root, "other"));
  other.appendMessage({ role: "user", content: "other session", timestamp: Date.now() });
  const app = createHandler(root);
  const ready = (handler = app.handler) =>
    waitFor(() => {
      const current = handler.conversation.snapshot().session;
      if (current?.status === "failed") throw new Error(JSON.stringify(current.diagnostics));
      return current?.status === "ready" ? current : undefined;
    });
  let backgroundFile!: string;
  try {
    expect((await app.post("open", { cwd })).status).toBe(202);
    const current = await ready();
    if (!current.sessionFile) throw new Error("Missing session file");
    backgroundFile = current.sessionFile;
    expect((await app.post("open", { cwd, sessionFile: other.getSessionFile() })).status).toBe(202);
    expect((await ready()).sessionId).toBe(other.getSessionId());
  } finally {
    await app.handler.close();
  }
  const reopened = SessionManager.open(backgroundFile, undefined, cwd);
  expect(reopened.getEntries().filter((entry) => entry.type === "usage")).toHaveLength(1);
  const history = await readFile(backgroundFile);
  await unlink(backgroundFile);
  const restored = createHandler(root);
  try {
    expect((await restored.post("open", { cwd, sessionFile: backgroundFile })).status).toBe(422);
    expect(await Bun.file(backgroundFile).exists()).toBe(false);
    await writeFile(backgroundFile, history);
    expect((await restored.post("open", { cwd, sessionFile: backgroundFile })).status).toBe(202);
    expect((await ready(restored.handler)).sessionFile).toBe(backgroundFile);
  } finally {
    await restored.handler.close();
  }
  expect(restored.errors).toEqual([]);
  expect(app.errors).toEqual([]);
});

it("records successful retained usage even if another session fails to close", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "usage.js"),
    `export default (pi) => pi.on("session_shutdown", () => pi.appendUsage({
      kind: "fixture", provider: "fixture", model: "worker",
      usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1,
        cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 } }
    }));`,
  );
  const other = SessionManager.create(cwd, join(root, "other"));
  other.appendMessage({ role: "user", content: "other session", timestamp: Date.now() });
  const app = createHandler(root);
  const ready = () =>
    waitFor(() => {
      const current = app.handler.conversation.snapshot().session;
      if (current?.status === "failed") throw new Error(JSON.stringify(current.diagnostics));
      return current?.status === "ready" ? current : undefined;
    });
  let closing: Promise<void> | undefined;
  try {
    expect((await app.post("open", { cwd })).status).toBe(202);
    const current = await ready();
    if (!current.sessionFile) throw new Error("Missing session file");
    const backgroundFile = current.sessionFile;
    expect((await app.post("open", { cwd, sessionFile: other.getSessionFile() })).status).toBe(202);
    await ready();
    await unlink(other.getSessionFile()!);
    closing = app.handler.close();
    await rejects(closing);
    expect(
      SessionManager.open(backgroundFile, undefined, cwd)
        .getEntries()
        .filter((entry) => entry.type === "usage"),
    ).toHaveLength(1);
  } finally {
    if (!closing) await app.handler.close();
  }
});
