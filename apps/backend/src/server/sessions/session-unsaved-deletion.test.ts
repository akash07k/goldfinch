import { afterEach, expect, it } from "bun:test";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { waitFor } from "../../test-support/wait";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

async function setup() {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const app = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => {
      throw error;
    },
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const post = (path: string, value: object) =>
    app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  async function open(sessionFile?: string) {
    expect((await post("open", { cwd, ...(sessionFile ? { sessionFile } : {}) })).status).toBe(202);
    return waitFor(() => {
      const session = app.conversation.snapshot().session;
      if (session?.status === "failed") throw new Error(JSON.stringify(session.diagnostics));
      return session?.status === "ready" && session.sessionFile
        ? { cwd, sessionFile: session.sessionFile, sessionId: session.sessionId }
        : undefined;
    }, "the session to become ready");
  }
  async function prepare(identity: Awaited<ReturnType<typeof open>>) {
    const response = await post("deletion", { action: "prepare", ...identity });
    expect(response.status).toBe(202);
    const result = (await response.json()) as { token: string; unsaved: boolean };
    await waitFor(
      () => app.conversation.deletionStatus(result.token).status !== "pending",
      "the deletion shutdown",
    );
    expect(app.conversation.deletionStatus(result.token).status).toBe("ready");
    return result;
  }
  return { app, cwd, root, post, open, prepare };
}

it("discards a verified unsaved session without deleting a file", async () => {
  const { app, post, open, prepare } = await setup();
  try {
    const identity = await open();
    expect(await Bun.file(identity.sessionFile).exists()).toBe(false);
    expect(
      (await post("deletion", { action: "prepare", ...identity, sessionId: "wrong" })).status,
    ).toBe(422);
    const prepared = await prepare(identity);
    expect(prepared.unsaved).toBe(true);
    expect(
      (await post("deletion", { action: "delete-permanently", ...identity, token: prepared.token }))
        .status,
    ).toBe(422);
    expect(
      (await post("deletion", { action: "discard-unsaved", ...identity, token: prepared.token }))
        .status,
    ).toBe(200);
    expect(app.conversation.hasRetained(identity.sessionId)).toBe(false);
    expect(app.conversation.snapshot().session).toBeNull();
    expect(await Bun.file(identity.sessionFile).exists()).toBe(false);
  } finally {
    await app.close();
  }
});

it("does not discard a session when a history file appears during shutdown", async () => {
  const { app, post, open, prepare } = await setup();
  try {
    const identity = await open();
    const prepared = await prepare(identity);
    const manager = app.conversation.retainedManager(identity.cwd, identity.sessionFile);
    if (!manager) throw new Error("Missing retained manager.");
    const history = `${JSON.stringify(manager.getHeader())}\n`;
    await mkdir(dirname(identity.sessionFile), { recursive: true });
    await writeFile(identity.sessionFile, history);
    const response = await post("deletion", {
      action: "discard-unsaved",
      ...identity,
      token: prepared.token,
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { code: "deletion-operation-failed" },
    });
    expect(app.conversation.deletionStatus(prepared.token).status).toBe("ready");
    expect(await readFile(identity.sessionFile, "utf8")).toBe(history);
    expect(app.conversation.hasRetained(identity.sessionId)).toBe(true);
    expect((await post("deletion", { action: "dismiss", token: prepared.token })).status).toBe(200);
  } finally {
    await app.close();
  }
});

it("does not treat externally removed saved history as an unsaved session", async () => {
  const { app, cwd, root, post, open } = await setup();
  const manager = SessionManager.create(cwd, join(root, "saved"));
  manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  const sessionFile = manager.getSessionFile()!;
  const contents = await readFile(sessionFile);
  try {
    const identity = await open(sessionFile);
    await unlink(sessionFile);
    expect((await post("deletion", { action: "prepare", ...identity })).status).toBe(422);
    expect(app.conversation.hasRetained(identity.sessionId)).toBe(true);
  } finally {
    await writeFile(sessionFile, contents);
    await app.close();
  }
});
