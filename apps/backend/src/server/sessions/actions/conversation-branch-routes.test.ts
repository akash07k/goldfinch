import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateSessionBranchResult } from "contracts";
import { loadSelection, saveSelection } from "../../../pi/legacy-selection-test-fixture";
import * as piSession from "../../../pi/sessions/session";
import { cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { waitFor } from "../../../test-support/wait";
import { createFoundationHandler } from "../../foundation";

afterEach(cleanupFixtures);

it("returns fork text without saving it on the backend or changing the source", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const targetId = source.appendMessage({ role: "user", content: "Fork text", timestamp: 1 });
  const sourceFile = source.getSessionFile()!;
  await saveSelection(root, {
    cwd,
    sessionFile: sourceFile,
    persistence: "persisted",
    draft: "Source draft",
  });
  const errors: Error[] = [];
  const app = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected debug action");
    },
    root,
    async () => {
      throw new Error("Unexpected composer action");
    },
    async () => {
      throw new Error("Unexpected roots action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
  const post = (path: string, value: unknown) =>
    app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  try {
    expect((await post("open", { cwd, sessionFile: sourceFile })).status).toBe(202);
    await waitFor(() => app.conversation.snapshot().session?.status === "ready", "the Pi session");
    expect(app.conversation.snapshot().session?.status).toBe("ready");
    const request = {
      sessionId: source.getSessionId(),
      kind: "fork",
      targetId,
      expectedLeafId: app.conversation.history(source.getSessionId()).leafId,
    };
    expect((await post("branch", { ...request, expectedLeafId: undefined })).status).toBe(400);
    const stale = await post("branch", { ...request, expectedLeafId: "stale" });
    expect(stale.status).toBe(409);
    expect(await stale.text()).toContain("History changed");
    expect((await loadSelection(root))?.draft).toBe("Source draft");
    const response = await post("branch", request);
    const body = await response.json();
    if (response.status !== 200) throw new Error(JSON.stringify(body));
    const result = validateSessionBranchResult(body);
    if (result.status !== "created") throw new Error("Unexpectedly cancelled");
    expect(result.selectedText).toBe("Fork text");
    expect(existsSync(join(root, "drafts"))).toBe(false);
    expect(existsSync(join(root, "unsent-draft.toml"))).toBe(false);
    expect(app.conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    expect((await loadSelection(root))?.draft).toBe("Source draft");
    expect((await post("open", { cwd: result.cwd, sessionFile: result.sessionFile })).status).toBe(
      202,
    );
    expect((await loadSelection(root))?.draft).toBe("Source draft");
    expect((await post("open", { cwd, sessionFile: sourceFile })).status).toBe(202);
    expect((await loadSelection(root))?.draft).toBe("Source draft");
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain("History changed");
    let destinationFile: string | undefined;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      destinationFile = options.sessionManager.getSessionFile();
      return undefined;
    });
    try {
      const canceled = await post("branch", request);
      expect(canceled.status).toBe(409);
      const failure = (await canceled.json()) as { error: { message: string } };
      if (!destinationFile) throw new Error("Missing destination path");
      expect(failure.error.message).toContain("startup was canceled");
      expect(failure.error.message).toContain(destinationFile);
      expect(failure.error.message).toContain("Fork text may not have been restored");
      expect(app.conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
    } finally {
      start.mockRestore();
    }
  } finally {
    await app.close();
  }
});
