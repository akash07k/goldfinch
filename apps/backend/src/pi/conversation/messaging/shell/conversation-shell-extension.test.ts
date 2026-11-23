import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../../conversation";
import { cleanupFixtures, fixture } from "../../../test-fixture";

afterEach(cleanupFixtures);

it("honors extension results and operations without falling back after a hook error", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `
    export default (pi) => pi.on("user_bash", async (event) => {
      if (event.command === "handled") return { result: {
        output: JSON.stringify({ cwd: event.cwd, excluded: event.excludeFromContext }),
        exitCode: 0, cancelled: false, truncated: false
      } };
      if (event.command === "custom") return { operations: {
        exec: async (command, cwd, options) => {
          options.onData(Buffer.from(command + ":" + cwd));
          return { exitCode: 0 };
        }
      } };
      throw new Error("hook refused");
    });
  `,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const id = manager.getSessionId();
  try {
    expect(await conversation.open(manager)).toBe(true);
    await conversation.prompt(id, "!! handled");
    await conversation.prompt(id, "! custom");
    const messages = manager
      .getEntries()
      .flatMap((entry) =>
        entry.type === "message" && entry.message.role === "bashExecution" ? [entry.message] : [],
      );
    expect(JSON.parse(messages[0]!.output)).toEqual({ cwd, excluded: true });
    expect(messages[1]?.output).toBe(`custom:${cwd}`);
    await rejects(conversation.prompt(id, "! touch should-not-exist"), /hook refused/);
    expect(existsSync(join(cwd, "should-not-exist"))).toBe(false);
    expect(messages).toHaveLength(2);
  } finally {
    await conversation.close();
  }
});

it("stops a running shell in its retained session without changing the selected session", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const marker = join(root, "shell-started");
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `
    import { writeFileSync } from "node:fs";
    export default (pi) => pi.on("user_bash", async () => ({ operations: {
      exec: async (command, cwd, { signal, onData }) => {
        onData(Buffer.from("partial"));
        writeFileSync(${JSON.stringify(marker)}, "started");
        await new Promise((resolve) => signal.aborted ? resolve() : signal.addEventListener("abort", resolve, { once: true }));
        return { exitCode: null };
      }
    } }));
  `,
  );
  const second = (await import("@earendil-works/pi-coding-agent")).SessionManager.inMemory(cwd);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const id = manager.getSessionId();
  try {
    expect(await conversation.open(manager)).toBe(true);
    const command = conversation.prompt(id, "! wait");
    const rejected = rejects(command, /canceled/i);
    for (let tries = 0; !existsSync(marker) && tries < 200; tries++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(existsSync(marker)).toBe(true);
    expect(conversation.snapshot().session?.idle).toBe(false);
    expect(() => conversation.prompt(id, "! another")).toThrow(/busy/i);
    expect(() => conversation.cycleThinking(id)).toThrow(/shell command/i);
    expect(await conversation.open(second)).toBe(true);
    await conversation.stop(id);
    await rejected;
    expect(conversation.snapshot().session?.sessionId).toBe(second.getSessionId());
    expect(await conversation.open(manager)).toBe(true);
    const shell = manager
      .getEntries()
      .findLast((entry) => entry.type === "message" && entry.message.role === "bashExecution");
    expect(shell).toMatchObject({ message: { output: "partial", cancelled: true } });
  } finally {
    await conversation.close();
  }
});

it("does not start local execution after Stop cancels a pending extension prompt", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("user_bash", async (_event, ctx) => {
      await ctx.ui.confirm("Shell permission", "Continue?");
    });`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const id = manager.getSessionId();
  try {
    expect(await conversation.open(manager)).toBe(true);
    const command = conversation.prompt(id, "! touch should-not-exist");
    const rejected = rejects(command, /stopped before execution/i);
    for (let tries = 0; !conversation.snapshot().session?.inputs.length && tries < 200; tries++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(conversation.snapshot().session?.inputs).toHaveLength(1);
    await conversation.stop(id);
    await rejected;
    expect(existsSync(join(cwd, "should-not-exist"))).toBe(false);
    expect(
      manager
        .getEntries()
        .some((entry) => entry.type === "message" && entry.message.role === "bashExecution"),
    ).toBe(false);
  } finally {
    await conversation.close();
  }
});
