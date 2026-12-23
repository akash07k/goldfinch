import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings } from "contracts";
import { loadSelection, saveSelection } from "../../../pi/legacy-selection-test-fixture";
import { cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { waitFor } from "../../../test-support/wait";
import { createFoundationHandler } from "../../foundation";

afterEach(cleanupFixtures);

it("makes a failed branch's extension editor action available to the frontend", async () => {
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
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const app = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    () => {},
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
  try {
    expect((await post("open", { cwd, sessionFile: sourceFile })).status).toBe(202);
    await waitFor(() => app.conversation.snapshot().session?.status === "ready", "the Pi session");
    const active = app.conversation.snapshot().session;
    if (!active?.thinkingLevel) throw new Error("Missing fixture thinking level");
    const alternate = active.thinkingLevel === "off" ? "medium" : "off";
    await writeFile(
      join(cwd, ".pi", "extensions", "editor-before-failure.js"),
      `export default (pi) => pi.on("session_start", (event, ctx) => {
        if (event.reason === "fork") {
          ctx.ui.setEditorText("Extension draft");
          pi.setThinkingLevel(${JSON.stringify(alternate)});
        }
      });`,
    );
    const response = await post("branch", {
      sessionId: source.getSessionId(),
      kind: "fork",
      targetId,
      expectedLeafId: app.conversation.history(source.getSessionId()).leafId,
    });
    expect(response.status).toBe(409);
    const failed = app.conversation.snapshot().background?.find((item) => item.status === "failed");
    const action = failed?.editorActions?.[0];
    if (!failed?.sessionFile || !action) throw new Error("Missing failed branch editor update");
    expect((await loadSelection(root))?.draft).toBe("Source draft");
    expect((await post("open", { cwd, sessionFile: failed.sessionFile })).status).toBe(202);
    expect(
      await (
        await post("editor/claim", { sessionId: failed.sessionId, id: action.id, review: true })
      ).json(),
    ).toEqual({ status: "claimed" });
    expect(action.text).toBe("Extension draft");
    expect(
      (await post("editor/acknowledge", { sessionId: failed.sessionId, id: action.id })).status,
    ).toBe(200);
    expect((await loadSelection(root))?.draft).toBe("Source draft");
    expect((await post("open", { cwd, sessionFile: sourceFile })).status).toBe(202);
    expect((await loadSelection(root))?.draft).toBe("Source draft");
    await expect(app.prepareDraftQuit()).resolves.toBeUndefined();
  } finally {
    await app.close();
  }
});
