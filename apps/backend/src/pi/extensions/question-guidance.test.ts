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
  expect(tool.description).toContain("display order");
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
              fields: [{ key: "choice", kind: "checkbox" }],
            },
          },
          {
            type: "toolCall",
            id: "invalid-text",
            name: "ask_user",
            arguments: {
              message: "Question",
              fields: [{ key: "field", kind: "text", title: 0 }],
            },
          },
          {
            type: "toolCall",
            id: "missing-options",
            name: "ask_user",
            arguments: {
              message: "Question",
              fields: [{ key: "field", kind: "multi" }],
            },
          },
          {
            type: "toolCall",
            id: "text-with-options",
            name: "ask_user",
            arguments: {
              message: "Question",
              fields: [{ key: "field", kind: "text", options: [] }],
            },
          },
          {
            type: "toolCall",
            id: "fractional-integer",
            name: "ask_user",
            arguments: {
              message: "Question",
              fields: [{ key: "field", kind: "integer", defaultValue: 1.5 }],
            },
          },
          {
            type: "toolCall",
            id: "coercible-boolean",
            name: "ask_user",
            arguments: {
              message: "Question",
              fields: [{ key: "field", kind: "boolean", defaultValue: "false" }],
            },
          },
          {
            type: "toolCall",
            id: "duplicate-keys",
            name: "ask_user",
            arguments: {
              message: "Question",
              fields: [
                { key: "field", kind: "text" },
                { key: "field", kind: "text" },
              ],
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
    expect(errors).toHaveLength(7);
    expect(errors.join("\n")).toContain("Invalid question tool arguments.");
    expect(errors.join("\n")).toContain("/fields/0/title");
    expect(errors.join("\n")).toContain(
      "Question options must be provided only for choice fields.",
    );
    expect(errors.join("\n")).toContain("Question default does not match the field type.");
    expect(errors.join("\n")).toContain("Question field keys must be distinct.");
    expect(requests.pending(manager.getSessionId())).toEqual([]);
  } finally {
    await requests.interruptSession(manager.getSessionId());
    session.dispose();
  }
}, 15_000);
