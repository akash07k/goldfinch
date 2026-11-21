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

it("keeps the most recent text and reports truncation", async () => {
  const { manager } = await fixture();
  manager.appendMessage({ role: "user", content: "a".repeat(24_000), timestamp: 1 });
  manager.appendMessage({ role: "user", content: "Latest", timestamp: 2 });
  const result = handoffTranscript(manager);
  expect(result.truncated).toBe(true);
  expect(Array.from(result.text)).toHaveLength(24_000);
  expect(result.text.endsWith("user:\nLatest")).toBe(true);
});
