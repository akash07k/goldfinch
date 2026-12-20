import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it.each(["pending", "answered"] as const)(
  "reopens after abrupt exit at the %s question boundary without resuming it",
  async (mode) => {
    const { root, cwd, agentDir } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.registerTool({
        name: "wait_fixture", label: "Wait", description: "Wait",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          await globalThis.__goldfinchWaitTool();
          return { content: [{ type: "text", text: "Finished" }], details: {} };
        }
      });`,
    );
    const manager = SessionManager.create(cwd, join(root, "history"));
    manager.appendMessage({ role: "user", content: "Existing", timestamp: Date.now() });
    const sessionFile = manager.getSessionFile()!;
    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "fixtures", "interrupted-question.ts"),
        cwd,
        sessionFile,
        mode,
        root,
      ],
      { env: process.env, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const [stdout, stderr, status] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect({ stdout, stderr, status }).toEqual({ stdout: "interrupted\n", stderr: "", status: 0 });

    const restored = SessionManager.open(sessionFile, undefined, cwd);
    expect(restored.getBranch()).not.toContainEqual(
      expect.objectContaining({
        message: expect.objectContaining({
          role: "toolResult",
          toolName: "ask_user",
          details: expect.objectContaining({
            response: expect.objectContaining({ outcome: "answered" }),
          }),
        }),
      }),
    );
    const journal = createQuestionJournal(root);
    const recovered = await journal.list();
    expect(recovered.errors).toEqual([]);
    if (mode === "answered") {
      expect(recovered.records).toEqual([
        expect.objectContaining({
          sessionId: manager.getSessionId(),
          toolCallId: "question",
          submissionId: "answer",
          response: {
            outcome: "answered",
            answers: { reason: { kind: "value", value: "Because" } },
          },
        }),
      ]);
    } else {
      expect(recovered.records).toEqual([]);
    }
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    provider.setResponses([fauxAssistantMessage("After reopening.")]);
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
      return result;
    });
    const conversation = createConversation(
      () => {},
      (error) => {
        throw error;
      },
      undefined,
      undefined,
      createQuestionRequests(journal, (error) => {
        throw error;
      }),
    );
    try {
      expect(await conversation.open(restored)).toBe(true);
      expect(conversation.snapshot().session?.questions ?? []).toEqual([]);
      expect(provider.state.callCount).toBe(0);
      await conversation.prompt(restored.getSessionId(), "Continue");
      expect(restored.getBranch().at(-1)).toMatchObject({
        message: { role: "assistant", content: [{ type: "text", text: "After reopening." }] },
      });
    } finally {
      try {
        await conversation.close();
      } finally {
        start.mockRestore();
      }
    }
  },
  20_000,
);
