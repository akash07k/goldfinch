import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createAskUserTool } from "./ask-user";
import { createInputRequests } from "./input";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";

afterEach(cleanupFixtures);

it("uses the SDK question tool over a same-name extension and records the answer", async () => {
  const { cwd, agentDir, manager } = await fixture();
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
  const inputs = createInputRequests(manager.getSessionId(), () => {
    if (inputs.pending().length) onReady();
  });
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    sessionManager: manager,
    customTools: [createAskUserTool(inputs)],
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
              title: "Choose",
              questions: [
                { kind: "single", question: "Which?", options: [{ label: "A" }, { label: "B" }] },
                { kind: "single", question: "Alternative?", options: [{ label: "A" }] },
                {
                  kind: "multiple",
                  question: "Which ones?",
                  options: [{ label: "A" }, { label: "B" }],
                },
                { kind: "text", question: "Why?" },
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
    const request = inputs.pending()[0]!;
    expect(request.method).toBe("question");
    inputs.respond(request.sessionId, request.id, {
      answers: [
        { selected: ["A"], custom: "Extra", comment: "Note", skipped: false },
        { selected: [], custom: "Custom choice", comment: "", skipped: false },
        { selected: ["A", "B"], custom: "Additional", comment: "", skipped: false },
        { selected: [], custom: "Because", comment: "", skipped: false },
      ],
    });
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
          status: "answered",
          answers: [
            { selected: ["A"], custom: "Extra", comment: "Note", skipped: false },
            { selected: [], custom: "Custom choice", comment: "", skipped: false },
            { selected: ["A", "B"], custom: "Additional", comment: "", skipped: false },
            { selected: [], custom: "Because", comment: "", skipped: false },
          ],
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
              title: "After reload",
              questions: [{ kind: "text", question: "Why?" }],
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
    const reloadedRequest = inputs.pending()[0]!;
    inputs.respond(reloadedRequest.sessionId, reloadedRequest.id, null);
    await reloaded;
    expect(Reflect.get(globalThis, "goldfinchConflictingQuestionTool")).toBeUndefined();
    expect(manager.getBranch().at(-1)).toMatchObject({
      message: { role: "assistant", content: [{ type: "text", text: "After reload." }] },
    });
  } finally {
    inputs.close();
    session.dispose();
    Reflect.deleteProperty(globalThis, "goldfinchConflictingQuestionRegistered");
    Reflect.deleteProperty(globalThis, "goldfinchConflictingQuestionTool");
  }
}, 15_000);
