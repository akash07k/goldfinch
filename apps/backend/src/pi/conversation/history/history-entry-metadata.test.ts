import { afterEach, expect, it } from "bun:test";
import { historyEntryMetadata } from "./history-entry-metadata";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("follows Pi's filters and searches entry content beyond the display label", async () => {
  const { manager } = await fixture();
  const { fauxAssistantMessage } = await loadFaux();
  const user = manager.appendMessage({
    role: "user",
    content: `${"a".repeat(140)} needle`,
    timestamp: 1,
  });
  const toolOnly = manager.appendMessage(fauxAssistantMessage([], { stopReason: "toolUse" }));
  const tool = manager.appendMessage({
    role: "toolResult",
    toolCallId: "call",
    toolName: "read",
    content: [{ type: "text", text: "tool contents" }],
    isError: false,
    timestamp: 2,
  });
  manager.appendLabelChange(user, "bookmark");
  const nodes = new Map<string, ReturnType<typeof manager.getTree>[number]>();
  const pending = manager.getTree();
  while (pending.length) {
    const node = pending.pop()!;
    nodes.set(node.entry.id, node);
    pending.push(...node.children);
  }
  const metadata = (id: string) => historyEntryMetadata(nodes.get(id)!, manager.getLeafId());
  expect(metadata(user)).toMatchObject({
    bookmark: "bookmark",
    bookmarkTime: expect.any(Number),
    filters: ["default", "no-tools", "user-only", "labeled-only", "all"],
  });
  expect(metadata(user).searchText).toContain("needle");
  expect(metadata(toolOnly).filters).toEqual([]);
  expect(metadata(tool).filters).toEqual(["default", "all"]);
  expect(metadata(tool).searchText).toContain("tool contents");
  expect(historyEntryMetadata(nodes.get(toolOnly)!, toolOnly).filters).toContain("all");
});
