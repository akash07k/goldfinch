import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation/conversation";
import { cleanupFixtures, fixture } from "../test-fixture";

afterEach(cleanupFixtures);

it("refuses extension session actions instead of reporting fake success", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.registerCommand("fixture", {
      handler: async (_args, ctx) => {
        const result = await ctx.newSession();
        ctx.ui.setStatus("fixture", String(result.cancelled));
      }
    });`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    await conversation.prompt(manager.getSessionId(), "/fixture", () => {});
    const session = conversation.snapshot().session;
    expect(session?.extensionUI?.statuses).toEqual([{ key: "fixture", text: "true" }]);
    expect(session?.diagnostics.map(({ message }) => message)).toContain(
      "Extension action newSession is not supported in Goldfinch.",
    );
  } finally {
    await conversation.close();
  }
});
