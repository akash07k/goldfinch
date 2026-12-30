import { afterEach, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";
import { createChatWorkspaces } from "./chat-workspace";
import { startPiSession } from "./session";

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

it("uses the general prompt unless the Pi profile supplies its own", async () => {
  const { root, agentDir } = await fixture();
  const chats = createChatWorkspaces(root);
  const cwd = await chats.create();
  const start = () =>
    startPiSession({
      sessionManager: SessionManager.inMemory(cwd),
      chat: true,
      askProjectTrust: async () => true,
      bindings: {
        onError: ({ error }) => {
          throw error;
        },
      },
    });

  const first = await start();
  if (!first) throw new Error("Chat startup was canceled");
  try {
    expect(first.session.systemPrompt).toContain("general-purpose assistant");
    expect(first.session.systemPrompt).toContain("available tools");
    expect(first.session.systemPrompt).not.toContain(
      "You are a coding assistant running inside pi",
    );
  } finally {
    first.session.dispose();
  }
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "SYSTEM.md"), "Use this custom prompt.");
  const second = await start();
  if (!second) throw new Error("Chat startup was canceled");
  try {
    expect(second.session.systemPrompt).toContain("Use this custom prompt.");
    expect(second.session.systemPrompt).not.toContain("general-purpose assistant");
  } finally {
    second.session.dispose();
  }
});

it("includes active tool guidance in the general chat prompt", async () => {
  const { manager } = await fixture();
  const result = await startPiSession({
    sessionManager: manager,
    chat: true,
    askProjectTrust: async () => true,
    bindings: {
      onError: ({ error }) => {
        throw error;
      },
    },
  });
  if (!result) throw new Error("Chat startup was canceled");
  const { session } = result;
  try {
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    const contexts: string[] = [];
    session.agent.streamFunction = (model, context, options) => {
      const sections = new Map<string, string>();
      for (const message of context.messages) {
        if (message.role !== "system") continue;
        for (const [name, value] of Object.entries(message.sections ?? {})) {
          if (value === null) sections.delete(name);
          else sections.set(name, value);
        }
      }
      contexts.push([...sections.values()].join("\n"));
      return provider.provider.streamSimple(model, context, options);
    };
    session.setActiveToolsByName([...new Set([...session.getActiveToolNames(), "edit"])]);
    provider.setResponses([fauxAssistantMessage("Ready.")]);
    await session.prompt("First.");
    expect(contexts.at(-1)).toContain("Each edits[].oldText must exactly and uniquely match");
    session.setActiveToolsByName(session.getActiveToolNames().filter((name) => name !== "edit"));
    provider.setResponses([fauxAssistantMessage("Ready.")]);
    await session.prompt("Second.");
    expect(contexts.at(-1)).not.toContain("Each edits[].oldText must exactly and uniquely match");
  } finally {
    session.dispose();
  }
});

it("updates chat tool guidance when tools change within a turn", async () => {
  const { cwd, manager } = await fixture();
  await writeFile(
    join(cwd, ".pi", "extensions", "toggle-edit.js"),
    `export default (pi) => {
      pi.registerTool({
        name: "enable_edit", label: "Enable edit", description: "Enable editing",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          pi.setActiveTools([...pi.getActiveTools(), "edit"]);
          return { content: [{ type: "text", text: "Done." }], details: {} };
        }
      });
    };`,
  );
  const result = await startPiSession({
    sessionManager: manager,
    chat: true,
    askProjectTrust: async () => true,
    bindings: {
      onError: ({ error }) => {
        throw error;
      },
    },
  });
  if (!result) throw new Error("Chat startup was canceled");
  const { session } = result;
  try {
    session.setActiveToolsByName(session.getActiveToolNames().filter((name) => name !== "edit"));
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    provider.setResponses([
      fauxAssistantMessage(
        [{ type: "toolCall", id: "enable", name: "enable_edit", arguments: {} }],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Ready."),
    ]);
    const contexts: string[] = [];
    session.agent.streamFunction = (model, context, options) => {
      const sections = new Map<string, string>();
      for (const message of context.messages) {
        if (message.role !== "system") continue;
        for (const [name, value] of Object.entries(message.sections ?? {})) {
          if (value === null) sections.delete(name);
          else sections.set(name, value);
        }
      }
      contexts.push([...sections.values()].join("\n"));
      return provider.provider.streamSimple(model, context, options);
    };
    await session.prompt("Enable editing.");
    expect(contexts).toHaveLength(2);
    expect(contexts[0]).not.toContain("Each edits[].oldText must exactly and uniquely match");
    expect(contexts[1]).toContain("Each edits[].oldText must exactly and uniquely match");
  } finally {
    session.dispose();
  }
});
