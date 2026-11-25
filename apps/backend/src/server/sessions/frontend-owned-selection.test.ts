import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

function handler(root: string, errors: Error[]) {
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  return createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
}

it("opens and switches valid sessions without reading or changing legacy draft records", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  first.appendMessage({ role: "user", content: "First", timestamp: 1 });
  second.appendMessage({ role: "user", content: "Second", timestamp: 2 });
  const paths = ["conversation.json", "unsent-draft.toml", "deletion-recovery.json"].map((name) =>
    join(root, name),
  );
  await Promise.all(paths.map((path) => writeFile(path, "invalid legacy data")));
  const errors: Error[] = [];
  const app = handler(root, errors);
  const open = (sessionFile: string) =>
    app.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, sessionFile }),
    });
  try {
    const selection = await app.app.request("http://127.0.0.1:1234/api/conversation/selection");
    expect(await selection.json()).toEqual({ selection: null });
    expect((await open(first.getSessionFile()!)).status).toBe(202);
    expect((await open(second.getSessionFile()!)).status).toBe(202);
    const missing = await open(join(root, "missing.jsonl"));
    expect(missing.status).toBe(422);
  } finally {
    await app.close();
  }
  for (const path of paths) expect(await readFile(path, "utf8")).toBe("invalid legacy data");
  expect(errors).toEqual([]);
});

it("deletes history and permits Quit without processing legacy draft records", async () => {
  const { root, cwd } = await fixture(false);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendMessage({ role: "user", content: "History", timestamp: 1 });
  const sessionFile = manager.getSessionFile()!;
  const paths = ["conversation.json", "unsent-draft.toml", "deletion-recovery.json"].map((name) =>
    join(root, name),
  );
  await Promise.all(paths.map((path) => writeFile(path, "invalid legacy data")));
  const errors: Error[] = [];
  const app = handler(root, errors);
  const identity = { cwd, sessionFile, sessionId: manager.getSessionId() };
  const post = (body: object) =>
    app.app.request("http://127.0.0.1:1234/api/conversation/deletion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    for (const [path, method] of [
      ["draft", "POST"],
      ["orphan", "GET"],
      ["orphan", "POST"],
      ["orphan/restore", "POST"],
      ["unsent", "GET"],
    ] as const) {
      const response = await app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
        method,
        ...(method === "POST"
          ? { headers: { "content-type": "application/json" }, body: "{}" }
          : {}),
      });
      expect(response.status).toBe(404);
    }
    const prepared = await post({ action: "prepare", ...identity });
    expect(prepared.status).toBe(202);
    const { token } = (await prepared.json()) as { token: string };
    for (let count = 0; count < 200; count++) {
      if (app.conversation.deletionStatus(token).status !== "pending") break;
      await Bun.sleep(5);
    }
    expect((await post({ action: "delete-permanently", ...identity, token })).status).toBe(200);
    expect(await Bun.file(sessionFile).exists()).toBe(false);
    app.conversation.prepareQuit();
    expect(await app.prepareDraftQuit()).toBe(0);
    app.conversation.cancelQuit();
  } finally {
    await app.close();
  }
  for (const path of paths) expect(await readFile(path, "utf8")).toBe("invalid legacy data");
  expect(errors).toEqual([]);
});

it("blocks Quit when an originally persisted empty session disappears", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const sessionFile = manager.getSessionFile()!;
  await mkdir(manager.getSessionDir(), { recursive: true });
  const history = `${JSON.stringify(manager.getHeader())}\n`;
  await writeFile(sessionFile, history);
  const app = handler(root, []);
  try {
    const response = await app.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, sessionFile }),
    });
    expect(response.status).toBe(202);
    for (let count = 0; count < 200; count++) {
      if (app.conversation.snapshot().session?.status === "ready") break;
      await Bun.sleep(5);
    }
    expect(app.conversation.snapshot().session?.status).toBe("ready");
    await unlink(sessionFile);
    try {
      app.conversation.prepareQuit();
      await rejects(app.prepareDraftQuit(), /retained session file/i);
      app.conversation.cancelQuit();
    } finally {
      await writeFile(sessionFile, history);
    }
  } finally {
    await app.close();
  }
});
