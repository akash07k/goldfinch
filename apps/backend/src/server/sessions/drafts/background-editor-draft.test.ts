import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings } from "contracts";
import { cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { createFoundationHandler } from "../../foundation";

afterEach(cleanupFixtures);

it("delivers a background extension editor action without backend draft persistence", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_start", (_event, ctx) => {
      (globalThis.goldfinchDraftEditors ??= []).push((text) => ctx.ui.setEditorText(text));
    });`,
  );
  const saved = SessionManager.create(cwd, join(root, "saved"));
  saved.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const createHandler = () =>
    createFoundationHandler(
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
  const post = (handler: ReturnType<typeof createHandler>, path: string, value: unknown) =>
    handler.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  const waitReady = async (handler: ReturnType<typeof createHandler>) => {
    for (let count = 0; count < 200; count++) {
      const session = handler.conversation.snapshot().session;
      if (session?.status === "ready") return session;
      if (session?.status === "failed") throw new Error(JSON.stringify(session.diagnostics));
      await Bun.sleep(5);
    }
    throw new Error("Timed out waiting for the Pi session");
  };
  const first = createHandler();
  let originalFile!: string;
  try {
    expect((await post(first, "open", { cwd })).status).toBe(202);
    const original = await waitReady(first);
    if (!original.sessionFile) throw new Error("Missing session file");
    originalFile = original.sessionFile;
    expect(await Bun.file(originalFile).exists()).toBe(false);
    expect((await post(first, "open", { cwd, sessionFile: saved.getSessionFile() })).status).toBe(
      202,
    );
    expect((await waitReady(first)).sessionId).toBe(saved.getSessionId());

    const editors = Reflect.get(globalThis, "goldfinchDraftEditors") as Array<
      (text: string) => void
    >;
    editors[0]!("background draft");
    const action = first.conversation
      .snapshot()
      .background?.find((item) => item.sessionId === original.sessionId)?.editorActions?.[0];
    if (!action) throw new Error("Missing background editor action");
    expect(
      await (
        await post(first, "editor/claim", {
          sessionId: original.sessionId,
          id: action.id,
          review: false,
        })
      ).json(),
    ).toEqual({ status: "review" });
    expect(
      await (
        await post(first, "editor/claim", {
          sessionId: original.sessionId,
          id: action.id,
          review: true,
        })
      ).json(),
    ).toEqual({ status: "claimed" });
    expect(action.text).toBe("background draft");
    expect(
      (await post(first, "editor/acknowledge", { sessionId: original.sessionId, id: action.id }))
        .status,
    ).toBe(200);
    expect(first.conversation.prepareQuit()).toEqual([]);
    expect(await first.prepareDraftQuit()).toBe(0);
    first.conversation.cancelQuit();
  } finally {
    try {
      await first.close();
    } finally {
      Reflect.deleteProperty(globalThis, "goldfinchDraftEditors");
    }
  }
  const second = createHandler();
  try {
    const response = await second.app.request("http://127.0.0.1:1234/api/conversation/unsent");
    expect(response.status).toBe(404);
    expect((await post(second, "open", { cwd })).status).toBe(202);
    await waitReady(second);
    expect((await post(second, "open", { cwd, sessionFile: originalFile })).status).toBe(422);
    expect(await Bun.file(originalFile).exists()).toBe(false);
  } finally {
    try {
      await second.close();
    } finally {
      Reflect.deleteProperty(globalThis, "goldfinchDraftEditors");
    }
  }
  expect(errors).toEqual([]);
});
