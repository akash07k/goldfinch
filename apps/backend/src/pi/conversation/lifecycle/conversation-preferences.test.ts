import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validateConversationEvent, validateSessionHistory } from "contracts";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it.each([
  [true, undefined, undefined, undefined],
  [false, undefined, false, undefined],
  [true, undefined, false, false],
  [true, true, undefined, true],
] as const)(
  "resolves explicit reasoning preference with trusted=%s, global=%s, project=%s",
  async (trusted, global, project, expected) => {
    const { cwd, agentDir, manager } = await fixture();
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ hideThinkingBlock: global }));
    await writeFile(
      join(cwd, ".pi", "settings.json"),
      JSON.stringify({ hideThinkingBlock: project }),
    );
    new ProjectTrustStore(agentDir).set(cwd, trusted);
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      const state = validateConversationEvent(conversation.snapshot());
      if (state.type !== "conversation-state") throw new Error("Missing conversation state");
      expect(state.session?.hideThinkingBlock).toBe(expected);
    } finally {
      await conversation.close();
    }
  },
);

for (const trusted of [true, false]) {
  it(`uses ${trusted ? "trusted project" : "global"} Pi presentation preferences`, async () => {
    const { cwd, agentDir, manager } = await fixture();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ hideThinkingBlock: false, treeFilterMode: "no-tools" }),
    );
    await writeFile(
      join(cwd, ".pi", "settings.json"),
      JSON.stringify({ hideThinkingBlock: true, treeFilterMode: "user-only" }),
    );
    new ProjectTrustStore(agentDir).set(cwd, trusted);
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      const state = validateConversationEvent(conversation.snapshot());
      if (state.type !== "conversation-state") throw new Error("Missing conversation state");
      const history = validateSessionHistory(conversation.history(manager.getSessionId()));
      expect(state.session?.hideThinkingBlock).toBe(trusted);
      expect(history.treeFilterMode).toBe(trusted ? "user-only" : "no-tools");
    } finally {
      await conversation.close();
    }
  });
}
