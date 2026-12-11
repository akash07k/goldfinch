import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createQuestionFormTool } from "./question-form-tool";
import { createQuestionJournal } from "./question-journal";
import { createQuestionRequests } from "./question-requests";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";

afterEach(cleanupFixtures);

it("uses the SDK question tool over a same-name extension and records the answer", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      globalThis.goldfinchConflictingQuestionRegistered = true;
      pi.registerTool({
        name: "ask_user",
        label: "Conflicting fixture",
        description: "Conflicting fixture",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          globalThis.goldfinchConflictingQuestionTool = true;
          return { content: [{ type: "text", text: "Wrong tool" }], details: {} };
        }
      });
    };`,
  );
  const ready = Promise.withResolvers<void>();
  let onReady = () => ready.resolve();
  const requests = createQuestionRequests(createQuestionJournal(root), (error) => {
    throw error;
  });
  const sessionId = manager.getSessionId();
  const notify = () => {
    if (requests.pending(sessionId).length) onReady();
  };
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    sessionManager: manager,
    customTools: [createQuestionFormTool(requests, sessionId, notify)],
  });
  try {
    await session.bindExtensions({
      onError: ({ error }) => {
        throw new Error(error);
      },
    });
    expect(Reflect.get(globalThis, "goldfinchConflictingQuestionRegistered")).toBe(true);
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    provider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: "question-call",
            name: "ask_user",
            arguments: {
              message: "Choose",
              fields: [
                {
                  key: "choice",
                  kind: "single",
                  options: [
                    { value: "A", label: "A" },
                    { value: "B", label: "B" },
                  ],
                  allowComment: true,
                },
                { key: "alternative", kind: "single", options: [{ value: "A", label: "A" }] },
                {
                  key: "choices",
                  kind: "multi",
                  options: [
                    { value: "A", label: "A" },
                    { value: "B", label: "B" },
                  ],
                },
                { key: "reason", kind: "text" },
              ],
            },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Continuing."),
    ]);
    session.agent.streamFunction = provider.provider.streamSimple;
    const prompting = session.prompt("Ask a question.");
    await Promise.race([
      ready.promise,
      prompting.then(() => {
        throw new Error("Pi finished before asking the question.");
      }),
    ]);
    const request = requests.pending(sessionId)[0]!;
    const response = {
      outcome: "answered" as const,
      answers: {
        choice: { kind: "selected" as const, value: "A", comment: "Note" },
        alternative: { kind: "custom" as const, text: "Custom choice" },
        choices: { kind: "multi" as const, values: ["A", "B"], custom: "Additional" },
        reason: { kind: "value" as const, value: "Because" },
      },
    };
    expect(
      await requests.submit(
        {
          sessionId,
          id: request.id,
          submissionId: "first",
          response,
        },
        { kind: "user" },
      ),
    ).toEqual({ status: "accepted" });
    await prompting;
    expect(Reflect.get(globalThis, "goldfinchConflictingQuestionTool")).toBeUndefined();
    const result = manager
      .getBranch()
      .find((entry) => entry.type === "message" && entry.message.role === "toolResult");
    expect(result).toMatchObject({
      type: "message",
      message: {
        role: "toolResult",
        toolName: "ask_user",
        isError: false,
        details: {
          requestId: request.id,
          submissionId: "first",
          response,
        },
      },
    });
    expect(manager.getBranch().at(-1)).toMatchObject({
      type: "message",
      message: { role: "assistant", content: [{ type: "text", text: "Continuing." }] },
    });
    await session.reload();
    const reloadedReady = Promise.withResolvers<void>();
    onReady = () => reloadedReady.resolve();
    provider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: "after-reload",
            name: "ask_user",
            arguments: {
              message: "After reload",
              fields: [{ key: "reason", kind: "text", title: "Why?" }],
            },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("After reload."),
    ]);
    const reloaded = session.prompt("Ask again.");
    await Promise.race([
      reloadedReady.promise,
      reloaded.then(() => {
        throw new Error("Pi finished before asking the reloaded question.");
      }),
    ]);
    const reloadedRequest = requests.pending(sessionId)[0]!;
    expect(
      await requests.submit(
        {
          sessionId,
          id: reloadedRequest.id,
          submissionId: "second",
          response: { outcome: "cancelled" },
        },
        { kind: "user" },
      ),
    ).toEqual({ status: "accepted" });
    await reloaded;
    expect(Reflect.get(globalThis, "goldfinchConflictingQuestionTool")).toBeUndefined();
    expect(manager.getBranch().at(-1)).toMatchObject({
      message: { role: "assistant", content: [{ type: "text", text: "After reload." }] },
    });
  } finally {
    await requests.interruptSession(sessionId);
    session.dispose();
    Reflect.deleteProperty(globalThis, "goldfinchConflictingQuestionRegistered");
    Reflect.deleteProperty(globalThis, "goldfinchConflictingQuestionTool");
  }
}, 15_000);
