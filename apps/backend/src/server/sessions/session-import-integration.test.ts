import { afterEach, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateImportSessionResult, validateSelectionResponse } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("imports a session and returns to the original retained runtime", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const incoming = SessionManager.create(cwd, join(root, "incoming"));
  first.appendMessage({ role: "user", content: "original", timestamp: Date.now() });
  incoming.appendMessage({ role: "user", content: "imported", timestamp: Date.now() });
  const firstFile = first.getSessionFile()!;
  const source = incoming.getSessionFile()!;
  const sourceContents = await readFile(source, "utf8");
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const app = createFoundationHandler(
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
  const post = (path: string, value: unknown) =>
    app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  const waitReady = async (id: string) => {
    for (let count = 0; count < 200; count++) {
      const state = app.conversation.snapshot().session;
      if (state?.sessionId === id && state.status === "ready") return state;
      if (state?.sessionId === id && state.status === "failed")
        throw new Error(JSON.stringify(state.diagnostics));
      await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for the selected session");
  };
  try {
    expect((await post("open", { cwd, sessionFile: firstFile })).status).toBe(202);
    await waitReady(first.getSessionId());
    const response = await post("import/prepare", {
      sessionId: first.getSessionId(),
      path: source,
    });
    expect(response.status).toBe(200);
    const imported = validateImportSessionResult(await response.json());
    expect(
      (await post("open", { cwd: imported.cwd, sessionFile: imported.sessionFile })).status,
    ).toBe(202);
    const opened = await waitReady(incoming.getSessionId());
    expect(JSON.stringify(opened.entries)).toContain("imported");
    expect(app.conversation.retainedManager(cwd, firstFile)).toBeDefined();
    const selection = await app.app.request("http://127.0.0.1:1234/api/conversation/selection");
    expect(validateSelectionResponse(await selection.json()).selection?.sessionFile).toBe(
      imported.sessionFile,
    );
    expect(await readFile(source, "utf8")).toBe(sourceContents);
    expect(await readFile(firstFile, "utf8")).toContain("original");
    expect((await post("open", { cwd, sessionFile: firstFile })).status).toBe(202);
    const restored = await waitReady(first.getSessionId());
    expect(JSON.stringify(restored.entries)).toContain("original");
    expect(app.conversation.retainedManager(cwd, imported.sessionFile)).toBeDefined();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
