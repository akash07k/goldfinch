import { afterEach, expect, it } from "bun:test";
import { join } from "node:path";
import { cleanupFixtures, fixture } from "../test-fixture";
import { createChatWorkspaces } from "./chat-workspace";

afterEach(cleanupFixtures);

it("creates distinct application-owned workspaces", async () => {
  const { root, cwd } = await fixture();
  const chats = createChatWorkspaces(root);
  const first = await chats.create();
  const second = await chats.create();
  expect(first).not.toBe(second);
  expect(chats.isChat(first)).toBe(true);
  expect(chats.isChat(second)).toBe(true);
  expect(chats.isChat(cwd)).toBe(false);
  expect(chats.isChat(join(first, "nested"))).toBe(false);
});
