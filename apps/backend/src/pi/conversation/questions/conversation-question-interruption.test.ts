import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { rejects } from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";
import { waitLimitMs } from "../../../test-support/wait";

afterEach(cleanupFixtures);

async function runInterruptedChild(command: string[], cwd: string | undefined, timeoutMs: number) {
  const child = Bun.spawn(command, {
    cwd,
    env: process.env,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  let finished = false;
  const exited = child.exited.then((status) => {
    finished = true;
    return status;
  });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<true>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      }),
    ]);
    if (timedOut && !finished) child.kill();
    const [output, errors, status] = await Promise.all([stdout, stderr, exited]);
    if (timedOut) {
      const stages = [
        ...errors.matchAll(
          /^interrupted-question stage: (start|session|extensions|provider|prompt|question|answer|wait)$/gm,
        ),
      ];
      const stage = stages.at(-1)?.[1] ?? "child startup";
      throw new Error(`Interrupted-question child timed out during ${stage}.`);
    }
    return { stdout: output, stderr: errors, status };
  } finally {
    clearTimeout(timer);
    if (!finished) child.kill();
    await exited;
  }
}

it("stops a stalled child before cleaning its fixture", async () => {
  const { root, cwd } = await fixture();
  await rejects(
    runInterruptedChild(
      [
        process.execPath,
        "-e",
        'console.error("interrupted-question stage: wait"); console.error("private fixture data"); setInterval(() => {}, 1000)',
      ],
      cwd,
      waitLimitMs,
    ),
    (error: unknown) => {
      expect(error).toBeInstanceOf(Error);
      if (!(error instanceof Error)) return false;
      expect(error.message).toContain("timed out during wait");
      expect(error.message).not.toContain("private fixture data");
      return true;
    },
  );
  await cleanupFixtures();
  expect(existsSync(root)).toBe(false);
});

it.each(["pending", "answered"] as const)(
  "reopens after abrupt exit at the %s question boundary without resuming it",
  async (mode) => {
    let stage = "preparing fixture";
    const warning = setTimeout(
      () => console.error(`Interrupted-question test is waiting at ${stage}.`),
      8_000,
    );
    try {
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
      stage = "waiting for child";
      const { stdout, stderr, status } = await runInterruptedChild(
        [
          process.execPath,
          join(import.meta.dir, "fixtures", "interrupted-question.ts"),
          cwd,
          sessionFile,
          mode,
          root,
        ],
        undefined,
        waitLimitMs,
      );
      const errors = stderr.replace(
        /^interrupted-question stage: (start|session|extensions|provider|prompt|question|answer|wait)\r?\n/gm,
        "",
      );
      expect({ stdout, errors, status }).toEqual({
        stdout: "interrupted\n",
        errors: "",
        status: 0,
      });

      stage = "recovering journal";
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
        stage = "opening conversation";
        expect(await conversation.open(restored)).toBe(true);
        expect(conversation.snapshot().session?.questions ?? []).toEqual([]);
        expect(provider.state.callCount).toBe(0);
        stage = "continuing conversation";
        await conversation.prompt(restored.getSessionId(), "Continue");
        expect(restored.getBranch().at(-1)).toMatchObject({
          message: { role: "assistant", content: [{ type: "text", text: "After reopening." }] },
        });
      } finally {
        try {
          stage = "closing conversation";
          await conversation.close();
        } finally {
          start.mockRestore();
        }
      }
    } finally {
      clearTimeout(warning);
    }
  },
  30_000,
);
