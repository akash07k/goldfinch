import { afterEach, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateSessionBranchResult } from "contracts";
import { loadSelection, saveSelection } from "../../../pi/legacy-selection-test-fixture";
import { cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { createFoundationHandler } from "../../foundation";

afterEach(cleanupFixtures);

function handler(dataRoot: string) {
  const errors: Error[] = [];
  const unexpected = async () => {
    throw new Error("Unexpected desktop action");
  };
  const instance = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unexpected,
    dataRoot,
    unexpected,
    unexpected,
    unexpected,
    unexpected,
  );
  const post = (path: string, value: unknown) =>
    instance.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  return { instance, errors, post };
}

async function waitReady(instance: ReturnType<typeof createFoundationHandler>) {
  for (let count = 0; count < 200; count++) {
    const session = instance.conversation.snapshot().session;
    if (session?.status === "ready") return session;
    if (session?.status === "failed") throw new Error(JSON.stringify(session.diagnostics));
    await Bun.sleep(5);
  }
  throw new Error("Timed out waiting for the Pi session");
}

it("does not recover a handoff draft from the backend after a normal quit", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "Original", timestamp: 1 });
  const sourceFile = source.getSessionFile()!;
  await saveSelection(root, {
    cwd,
    sessionFile: sourceFile,
    persistence: "persisted",
    draft: "Source",
  });
  const first = handler(root);
  let destinationFile = "";
  try {
    expect((await first.post("open", { cwd, sessionFile: sourceFile })).status).toBe(202);
    const session = await waitReady(first.instance);
    if (!session.model) throw new Error("Missing session model");
    const response = await first.post("handoff/destination", {
      sessionId: session.sessionId,
      continuation: {
        provider: session.model.provider,
        id: session.model.id,
        thinkingLevel: session.thinkingLevel,
      },
    });
    expect(response.status).toBe(200);
    const result = validateSessionBranchResult(await response.json());
    if (result.status !== "created") throw new Error("Destination canceled");
    destinationFile = result.sessionFile;
    expect(existsSync(destinationFile)).toBe(false);
    expect(first.instance.conversation.snapshot().session?.sessionId).toBe(session.sessionId);
    expect(first.instance.conversation.prepareQuit()).toEqual([]);
    expect(await first.instance.prepareDraftQuit()).toBe(0);
  } finally {
    await first.instance.close();
  }
  expect(first.errors).toEqual([]);

  const second = handler(root);
  try {
    expect((await second.post("open", { cwd })).status).toBe(202);
    await waitReady(second.instance);
    const response = await second.instance.app.request(
      "http://127.0.0.1:1234/api/conversation/unsent",
    );
    expect(response.status).toBe(404);
    expect(existsSync(destinationFile)).toBe(false);
    expect((await loadSelection(root))?.draft).toBe("Source");
  } finally {
    await second.instance.close();
  }
  expect(second.errors).toEqual([]);
});
