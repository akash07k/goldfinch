import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("starts a separate session with Pi lifecycle metadata without replacing the source", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const eventsFile = join(root, "events.jsonl");
  await writeFile(
    join(cwd, ".pi", "extensions", "start-events.js"),
    `import { appendFileSync } from "node:fs";
     export default (pi) => pi.on("session_start", (event) =>
       appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify(event) + "\\n"));`,
  );
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "Original", timestamp: 1 });
  const destination = SessionManager.create(cwd, join(root, "sessions"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    const sourceEntries = structuredClone(source.getEntries());
    expect(
      await conversation.open(destination, {
        type: "session_start",
        reason: "fork",
        previousSessionFile: source.getSessionFile(),
      }),
    ).toBe(true);
    const events = (await readFile(eventsFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events).toEqual([
      { type: "session_start", reason: "startup" },
      { type: "session_start", reason: "fork", previousSessionFile: source.getSessionFile() },
    ]);
    expect(conversation.hasRetained(source.getSessionId())).toBe(true);
    expect(source.getEntries()).toEqual(sourceEntries);
    expect(await conversation.open(source)).toBe(true);
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
  } finally {
    await conversation.close();
  }
});

it.each([true, false])(
  "keeps a failed startup's editor update claimable (background: %s)",
  async (background) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const source = SessionManager.create(cwd, join(root, "sessions"));
    const destination = SessionManager.create(cwd, join(root, "sessions"));
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await conversation.open(source)).toBe(true);
      const active = conversation.snapshot().session;
      if (!active?.model || !active.thinkingLevel) throw new Error("Missing fixture model");
      const initialThinking = active.thinkingLevel === "off" ? "off" : "medium";
      const alternate = initialThinking === "off" ? "medium" : "off";
      await writeFile(
        join(cwd, ".pi", "extensions", "editor-before-failure.js"),
        `export default (pi) => pi.on("session_start", (event, ctx) => {
        if (event.reason === "fork") {
          ctx.ui.setEditorText("fixture draft");
          pi.setThinkingLevel(${JSON.stringify(alternate)});
        }
      });`,
      );
      await rejects(
        conversation.open(
          destination,
          { type: "session_start", reason: "fork", previousSessionFile: source.getSessionFile() },
          {
            background,
            ...(background ? { prepareDestination: async () => {} } : {}),
            initialSelection: {
              provider: active.model.provider,
              modelId: active.model.id,
              thinkingLevel: initialThinking,
            },
          },
        ),
        /Cannot restore the requested model and thinking level/,
      );
      const snapshot = conversation.snapshot();
      const failed = background
        ? snapshot.background?.find((item) => item.sessionId === destination.getSessionId())
        : snapshot.session;
      const action = failed?.editorActions?.[0];
      expect(failed?.status).toBe("failed");
      expect(action?.text).toBe("fixture draft");
      if (!action) throw new Error("Missing failed session editor update");
      expect(await conversation.open(destination)).toBe(true);
      expect(conversation.snapshot().session?.sessionId).toBe(destination.getSessionId());
      expect(conversation.snapshot().session?.status).toBe("failed");
      conversation.claimEditorAction(destination.getSessionId(), action.id);
      conversation.acknowledgeEditorAction({
        sessionId: destination.getSessionId(),
        id: action.id,
      });
      expect(await conversation.open(destination)).toBe(true);
      expect(conversation.snapshot().session?.status).toBe("ready");
      conversation.prepareQuit();
      conversation.finishEditorQuit(conversation.editorQuitToken());
      conversation.cancelQuit();
    } finally {
      await conversation.close();
    }
  },
);
