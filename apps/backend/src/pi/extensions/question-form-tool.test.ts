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
              requestedSchema: {
                fieldOrder: ["enabled", "count"],
                properties: {
                  enabled: { type: "boolean", default: false },
                  count: { type: "integer", default: 0 },
                },
              },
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
    const response = {
      outcome: "answered" as const,
      answers: {
        enabled: { kind: "value" as const, value: false },
        count: { kind: "value" as const, value: 0 },
      },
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
