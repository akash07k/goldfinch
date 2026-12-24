import { afterEach, expect, it } from "bun:test";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";
import { handoffTranscript } from "./handoff-transcript";

afterEach(cleanupFixtures);

it("includes visible conversation text without images, tool results or private reasoning", async () => {
  const { manager } = await fixture();
  const { fauxAssistantMessage } = await loadFaux();
  manager.appendMessage({
    role: "user",
    content: [
      { type: "text", text: "Question" },
      { type: "image", data: "image-secret", mimeType: "image/png" },
    ],
    timestamp: 1,
  });
  const assistant = fauxAssistantMessage("Answer");
  assistant.content.push({ type: "thinking", thinking: "private-reasoning" });
  manager.appendMessage(assistant);
  manager.appendMessage({
    role: "toolResult",
    toolCallId: "call",
    toolName: "read",
    content: [{ type: "text", text: "tool-result" }],
    isError: false,
    timestamp: 2,
  });

  expect(handoffTranscript(manager)).toEqual({
    text: "user:\nQuestion\n\nassistant:\nAnswer",
    truncated: false,
  });
});

it("keeps a branch summary after the messages that preceded it", async () => {
  const { manager } = await fixture();
  const start = manager.appendMessage({ role: "user", content: "Before", timestamp: 1 });
  manager.branchWithSummary(start, "Branch notes");
  manager.appendMessage({ role: "user", content: "After", timestamp: 2 });
  expect(handoffTranscript(manager).text).toBe(
    "user:\nBefore\n\nsummary of a branch this conversation came back from:\nBranch notes\n\nuser:\nAfter",
  );
});

it("keeps the most recent text and reports truncation", async () => {
  const { manager } = await fixture();
  manager.appendMessage({ role: "user", content: "a".repeat(24_000), timestamp: 1 });
  manager.appendMessage({ role: "user", content: "Latest", timestamp: 2 });
  const result = handoffTranscript(manager);
  expect(result.truncated).toBe(true);
  expect(Array.from(result.text)).toHaveLength(24_000);
  expect(result.text.endsWith("user:\nLatest")).toBe(true);
});

it("keeps a compaction summary when recent messages exceed the limit", async () => {
  const { manager } = await fixture();
  manager.appendMessage({ role: "user", content: "Old", timestamp: 1 });
  const kept = manager.appendMessage({ role: "user", content: "a".repeat(24_000), timestamp: 2 });
  manager.appendCompaction("Decisions so far", kept, 1000);
  manager.appendMessage({ role: "user", content: "Latest", timestamp: 3 });
  const result = handoffTranscript(manager);
  expect(result.truncated).toBe(true);
  expect(Array.from(result.text)).toHaveLength(24_000);
  expect(result.text.startsWith("summary of earlier conversation:\nDecisions so far\n\n")).toBe(
    true,
  );
  expect(result.text.endsWith("user:\nLatest")).toBe(true);
});
