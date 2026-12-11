import { afterEach, expect, it } from "bun:test";
import { createAgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createQuestionFormTool } from "./question-form-tool";
import { createQuestionJournal } from "./question-journal";
import { createQuestionRequests } from "./question-requests";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";

afterEach(cleanupFixtures);

it("records the request, submission, and Pi tool call with the accepted answer", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const ready = Promise.withResolvers<void>();
  const questions = createQuestionRequests(createQuestionJournal(root), (error) => {
    throw error;
  });
  const sessionId = manager.getSessionId();
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    sessionManager: manager,
    customTools: [createQuestionFormTool(questions, sessionId, ready.resolve)],
  });
  try {
    await session.bindExtensions({
      onError: ({ error }) => {
        throw new Error(error);
      },
    });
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
                  key: "2",
                  kind: "single",
                  options: [
                    { value: "a", label: "Alpha", description: "First", recommended: true },
                  ],
                  defaultValue: "a",
                  allowComment: true,
                  strict: true,
                },
                { key: "enabled", kind: "boolean", defaultValue: false },
                { key: "__proto__", kind: "multi", options: [], defaultValues: [] },
                { key: "count", kind: "integer", defaultValue: 0 },
                { key: "1", kind: "text", defaultValue: "" },
                { key: "amount", kind: "number", defaultValue: 0.5 },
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
    const request = questions.pending(sessionId)[0];
    if (!request) throw new Error("Expected a pending question.");
    expect(request.form.requestedSchema.fieldOrder).toEqual([
      "2",
      "enabled",
      "__proto__",
      "count",
      "1",
      "amount",
    ]);
    expect(request.form.requestedSchema.properties["2"]).toMatchObject({
      type: "string",
      oneOf: [{ const: "a", title: "Alpha" }],
      optionMetadata: [{ value: "a", description: "First", recommended: true }],
      default: "a",
      allowComment: true,
      validation: { strict: true },
    });
    expect(request.form.requestedSchema.properties.enabled).toEqual({
      type: "boolean",
      default: false,
    });
    expect(request.form.requestedSchema.properties["__proto__"]).toMatchObject({
      type: "array",
      default: [],
    });
    expect(request.form.requestedSchema.properties.count).toEqual({ type: "integer", default: 0 });
    expect(request.form.requestedSchema.properties["1"]).toEqual({ type: "string", default: "" });
    expect(request.form.requestedSchema.properties.amount).toEqual({
      type: "number",
      default: 0.5,
    });
    const response = {
      outcome: "answered" as const,
      answers: Object.fromEntries([
        ["2", { kind: "selected" as const, value: "a", comment: "Note" }],
        ["enabled", { kind: "value" as const, value: false }],
        ["__proto__", { kind: "multi" as const, values: [] }],
        ["count", { kind: "value" as const, value: 0 }],
        ["1", { kind: "value" as const, value: "" }],
        ["amount", { kind: "value" as const, value: 0.5 }],
      ]),
    };
    expect(
      await questions.submit(
        { sessionId, id: request.id, submissionId: "submission", response },
        { kind: "user" },
      ),
    ).toEqual({ status: "accepted" });
    await prompting;
    const result = manager
      .getBranch()
      .find((entry) => entry.type === "message" && entry.message.role === "toolResult");
    expect(result).toMatchObject({
      message: {
        role: "toolResult",
        toolCallId: "question-call",
        toolName: "ask_user",
        isError: false,
        details: {
          requestId: request.id,
          toolCallId: "question-call",
          submissionId: "submission",
          provenance: { kind: "user" },
          response,
        },
      },
    });
  } finally {
    await session.abort();
    session.dispose();
  }
}, 15_000);
