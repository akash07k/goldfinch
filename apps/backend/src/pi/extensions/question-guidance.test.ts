import { afterEach, expect, it } from "bun:test";
import { createAgentSession } from "@earendil-works/pi-coding-agent";
import { createAskUserTool } from "./ask-user";
import { createInputRequests } from "./input";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";

afterEach(cleanupFixtures);

it("describes every supported question kind to the model", () => {
  const tool = createAskUserTool(createInputRequests("session", () => {}));
  expect(tool.description).toContain("single");
  expect(tool.description).toContain("multiple");
  expect(tool.description).toContain("text");
});

it("reports all supported kinds when Pi rejects an invalid kind", async () => {
  const { cwd, agentDir, manager } = await fixture();
  const inputs = createInputRequests(manager.getSessionId(), () => {});
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    sessionManager: manager,
    customTools: [createAskUserTool(inputs)],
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
              title: "Question",
              questions: [{ kind: "checkbox", question: "Which?", options: [{ label: "A" }] }],
            },
          },
          {
            type: "toolCall",
            id: "invalid-text",
            name: "ask_user",
            arguments: { title: "Question", questions: [{ kind: "invalid", question: "Why?" }] },
          },
          {
            type: "toolCall",
            id: "missing-options",
            name: "ask_user",
            arguments: { title: "Question", questions: [{ kind: "multiple", question: "Which?" }] },
          },
          {
            type: "toolCall",
            id: "text-with-options",
            name: "ask_user",
            arguments: {
              title: "Question",
              questions: [{ kind: "text", question: "Why?", options: [{ label: "A" }] }],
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
    for (const error of errors.slice(0, 2)) {
      const diagnostic = error.split("\n\nReceived arguments:")[0];
      expect(diagnostic).toContain('"single"');
      expect(diagnostic).toContain('"multiple"');
      expect(diagnostic).toContain('"text"');
    }
    expect(errors[2]).toContain("Validation failed");
    expect(errors[3]).toContain("Validation failed");
    expect(inputs.pending()).toEqual([]);
  } finally {
    inputs.close();
    session.dispose();
  }
}, 15_000);
