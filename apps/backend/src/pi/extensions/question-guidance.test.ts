import { afterEach, expect, it } from "bun:test";
import { createAgentSession } from "@earendil-works/pi-coding-agent";
import { createQuestionFormTool } from "./question-form-tool";
import { createQuestionJournal } from "./question-journal";
import { createQuestionRequests } from "./question-requests";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";

afterEach(cleanupFixtures);

it("reports invalid field shapes without opening a question", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  const requests = createQuestionRequests(createQuestionJournal(root), (error) => {
    throw error;
  });
  const tool = createQuestionFormTool(requests, manager.getSessionId(), () => {});
  expect(tool.description).toContain("requestedSchema");
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    sessionManager: manager,
    customTools: [tool],
  });
  try {
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    provider.setResponses([
      fauxAssistantMessage(
        [
          {
            type: "toolCall",
            id: "invalid-choice",
            name: "ask_user",
            arguments: {
              message: "Question",
              requestedSchema: {
                fieldOrder: ["choice"],
                properties: { choice: { type: "checkbox" } },
              },
            },
          },
          {
            type: "toolCall",
            id: "invalid-text",
            name: "ask_user",
            arguments: {
              message: "Question",
              requestedSchema: {
                fieldOrder: ["field"],
                properties: { field: { type: "invalid" } },
              },
            },
          },
          {
            type: "toolCall",
            id: "missing-options",
            name: "ask_user",
            arguments: {
              message: "Question",
              requestedSchema: { fieldOrder: ["field"], properties: { field: { type: "array" } } },
            },
          },
          {
            type: "toolCall",
            id: "text-with-options",
            name: "ask_user",
            arguments: {
              message: "Question",
              requestedSchema: {
                fieldOrder: ["field"],
                properties: { field: { type: "string", unsupported: true } },
              },
            },
          },
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Continuing."),
    ]);
    session.agent.streamFunction = provider.provider.streamSimple;
    await session.prompt("Ask invalid questions.");
    const errors = manager
      .getBranch()
      .flatMap((entry) =>
        entry.type === "message" && entry.message.role === "toolResult" && entry.message.isError
          ? entry.message.content.filter((part) => part.type === "text").map((part) => part.text)
          : [],
      );
    expect(errors).toHaveLength(4);
    for (const error of errors) expect(error).toContain("Validation failed");
    expect(requests.pending(manager.getSessionId())).toEqual([]);
  } finally {
    await requests.interruptSession(manager.getSessionId());
    session.dispose();
  }
}, 15_000);
