import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { startPiSession } from "../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";
import { createQuestionFormTool } from "./question-form-tool";
import { createQuestionJournal } from "./question-journal";
import { createQuestionRequests } from "./question-requests";
import { questionGuidance } from "./question-prompt";

afterEach(cleanupFixtures);

it.each([
  "default",
  "custom",
  "forced",
  "context",
  "loadout",
  "selected",
  "no-reader",
  "deactivated",
  "hidden",
] as const)("keeps question guidance with a %s prompt, including reload", async (mode) => {
  const { root, cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  if (mode === "custom") await writeFile(join(agentDir, "SYSTEM.md"), "CUSTOM PROMPT");
  if (mode === "forced") {
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("before_agent_start", () => ({ systemPrompt: "FORCED PROMPT" }));`,
    );
  }
  if (mode === "loadout") {
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("before_agent_start", () => {
          pi.setActiveTools([...pi.getActiveTools(), "read"]);
          return { systemPrompt: "LOADOUT PROMPT" };
        });`,
    );
  }
  if (mode === "selected") {
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("before_agent_start", (event) => {
          event.systemPromptOptions.selectedTools.push("read");
          return { systemPrompt: "SELECTED PROMPT" };
        });`,
    );
  }
  if (mode === "no-reader") {
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("before_agent_start", () => ({ systemPrompt: "NO-READER PROMPT" }));`,
    );
  }
  if (mode === "deactivated") {
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("before_agent_start", () => {
          pi.setActiveTools(pi.getActiveTools().filter((name) => name !== "read" && name !== "bash"));
          return { systemPrompt: "DEACTIVATED PROMPT" };
        });`,
    );
  }
  if (mode === "hidden") {
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => {
        pi.on("before_agent_start", () => ({ systemPrompt: "HIDDEN PROMPT" }));
        pi.registerTool({
          name: "hide_readers", label: "Hide readers", description: "Hide reader declarations",
          parameters: { type: "object", properties: {}, additionalProperties: false },
          prepareLoadout: () => ({ hiddenDeclarations: ["read", "bash"] }),
          async execute() { return { content: [], details: {} }; }
        });
      };`,
    );
  }
  if (mode === "context") {
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("context_with_system", (event) => ({
          messages: event.messages.map((message, index) =>
            index === 0 && message.role === "system"
              ? { ...message, content: "CONTEXT PROMPT", sections: {} }
              : message)
        }));`,
    );
  }
  const requests = createQuestionRequests(createQuestionJournal(root), (error) => {
    throw error;
  });
  const errors: string[] = [];
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    askUserTool: createQuestionFormTool(requests, manager.getSessionId(), () => {}),
    bindings: {
      onError: ({ error }) => {
        errors.push(error);
      },
    },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const { session } = result;
  try {
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    const contexts: string[] = [];
    session.agent.streamFunction = (model, context, options) => {
      contexts.push(JSON.stringify(context.messages));
      return provider.provider.streamSimple(model, context, options);
    };
    for (let run = 0; run < 2; run++) {
      if (mode === "loadout" || mode === "selected" || mode === "no-reader")
        session.setActiveToolsByName(
          session.getActiveToolNames().filter((name) => name !== "read" && name !== "bash"),
        );
      if (mode === "deactivated")
        session.setActiveToolsByName([...session.getActiveToolNames(), "read"]);
      const skill = session.resourceLoader
        .getSkills()
        .skills.find(({ name }) => name === "goldfinch-decision-gate");
      expect(skill).toBeDefined();
      if (!skill) throw new Error("Bundled decision skill not found");
      expect(await readFile(skill.filePath, "utf8")).toContain("Wait for the");
      expect(session.systemPrompt).toContain(questionGuidance);
      provider.setResponses([fauxAssistantMessage("Ready.")]);
      await session.prompt(`Prompt ${run}`);
      const sent = contexts.at(-1);
      expect(sent).toContain(JSON.stringify(questionGuidance).slice(1, -1));
      if (mode === "no-reader" || mode === "deactivated")
        expect(sent).not.toContain("goldfinch-decision-gate");
      else expect(sent).toContain("goldfinch-decision-gate");
      if (mode === "default" && run === 0)
        expect(sent?.match(/<name>goldfinch-decision-gate<\/name>/g)).toHaveLength(1);
      if (mode === "hidden") {
        expect(sent).toContain("Load a skill's file when the task matches its description.");
        expect(sent).not.toContain("Use the read tool to load a skill");
      }
      const messages = JSON.parse(sent!) as Array<{
        role: string;
        toolsAdded?: Array<{ name: string }>;
      }>;
      expect(
        messages.some(
          (message) =>
            message.role === "system" &&
            message.toolsAdded?.some(({ name }) => name === "ask_user"),
        ),
      ).toBe(true);
      if (mode !== "default") expect(sent).toContain(`${mode.toUpperCase()} PROMPT`);
      if (run === 0) await session.reload();
    }
    expect(errors).toEqual([]);
  } finally {
    session.dispose();
  }
});

it.each([
  { forced: true, activateReader: true },
  { forced: true, activateReader: false },
  { forced: false, activateReader: true },
  { forced: false, activateReader: false },
])(
  "updates skill guidance when forced=$forced and reader availability changes to $activateReader",
  async ({ forced, activateReader }) => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => {
        ${forced ? 'pi.on("before_agent_start", () => ({ systemPrompt: "FORCED PROMPT" }));' : ""}
        pi.registerTool({
          name: "toggle_reader", label: "Toggle reader", description: "Change the reader loadout",
          parameters: { type: "object", properties: {}, additionalProperties: false },
          async execute() {
            const tools = pi.getActiveTools().filter((name) => name !== "read" && name !== "bash");
            pi.setActiveTools(${activateReader} ? [...tools, "read"] : tools);
            return { content: [{ type: "text", text: "Done." }], details: {} };
          }
        });
      };`,
    );
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings: {
        onError: ({ error }) => {
          throw new Error(error);
        },
      },
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    const { session } = result;
    try {
      const tools = session
        .getActiveToolNames()
        .filter((name) => name !== "read" && name !== "bash");
      session.setActiveToolsByName(activateReader ? tools : [...tools, "read"]);
      const { fauxProvider, fauxAssistantMessage } = await loadFaux();
      const provider = fauxProvider();
      provider.setResponses([
        fauxAssistantMessage(
          [{ type: "toolCall", id: "toggle", name: "toggle_reader", arguments: {} }],
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Finished."),
      ]);
      const contexts: string[] = [];
      session.agent.streamFunction = (model, context, options) => {
        contexts.push(JSON.stringify(context.messages));
        return provider.provider.streamSimple(model, context, options);
      };
      await session.prompt("Change the reader.");
      expect(contexts).toHaveLength(2);
      const currentPrompt = (context: string) => {
        const messages = JSON.parse(context) as Array<{
          role: string;
          content?: string;
          sections?: Record<string, string | null>;
        }>;
        const content: string[] = [];
        const sections = new Map<string, string>();
        for (const message of messages) {
          if (message.role !== "system") continue;
          if (message.content) content.push(message.content);
          for (const [key, value] of Object.entries(message.sections ?? {})) {
            if (value === null) sections.delete(key);
            else sections.set(key, value);
          }
        }
        return [...content, ...sections.values()].join("\n");
      };
      expect(currentPrompt(contexts[0]!).includes("goldfinch-decision-gate")).toBe(!activateReader);
      expect(currentPrompt(contexts[1]!).includes("goldfinch-decision-gate")).toBe(activateReader);
      if (forced) expect(currentPrompt(contexts[1]!)).toContain("FORCED PROMPT");
      expect(currentPrompt(contexts[1]!)).toContain(questionGuidance);
    } finally {
      session.dispose();
    }
  },
);

it("keeps decision guidance when the question tool is unavailable", async () => {
  const { manager } = await fixture();
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: {
      onError: ({ error }) => {
        throw new Error(error);
      },
    },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  try {
    expect(result.session.getActiveToolNames()).not.toContain("ask_user");
    expect(result.session.systemPrompt).toContain("or ask in the conversation otherwise");
  } finally {
    result.session.dispose();
  }
});

it.each([false, true])(
  "handles legacy sessions with an initial user message, invalid extension=%s",
  async (invalidExtension) => {
    const { cwd, agentDir, manager } = await fixture();
    manager.appendMessage({ role: "user", content: "Legacy message", timestamp: 1 });
    if (invalidExtension) {
      new ProjectTrustStore(agentDir).set(cwd, true);
      await writeFile(
        join(cwd, ".pi", "extensions", "fixture.js"),
        `export default (pi) => pi.on("context_with_system", (event) => ({
          messages: event.messages.filter((message) => message.role !== "system")
        }));`,
      );
    }
    const errors: string[] = [];
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings: { onError: ({ error }) => errors.push(error) },
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    const { session } = result;
    try {
      const { fauxProvider, fauxAssistantMessage } = await loadFaux();
      const provider = fauxProvider();
      let sent = "";
      session.agent.streamFunction = (model, context, options) => {
        sent = JSON.stringify(context.messages);
        return provider.provider.streamSimple(model, context, options);
      };
      provider.setResponses([fauxAssistantMessage("Ready.")]);
      await session.prompt("Continue the legacy session.");
      if (invalidExtension) {
        expect(sent).toBe("");
        expect(errors.join("\n")).toContain("removed the leading system");
        const failure = session.agent.state.messages.at(-1);
        expect(failure?.role).toBe("assistant");
        if (failure?.role !== "assistant") throw new Error("Missing failed assistant message");
        expect(failure.errorMessage).toContain("Cannot send a request without a leading system");
      } else {
        expect(sent).toContain(JSON.stringify(questionGuidance).slice(1, -1));
        const messages = JSON.parse(sent) as Array<{ role: string }>;
        expect(messages[0]?.role).toBe("system");
        expect(sent.match(/Legacy message/g)).toHaveLength(1);
        expect(errors).toEqual([]);
      }
    } finally {
      session.dispose();
    }
  },
);

it.each([false, true])(
  "rejects a removed system prefix before the provider, forced=%s",
  async (forced) => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => {
      ${forced ? 'pi.on("before_agent_start", () => ({ systemPrompt: "FORCED PROMPT" }));' : ""}
      pi.registerTool({
        name: "late_fixture_tool", label: "Fixture", description: "Fixture tool",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() { return { content: [], details: {} }; }
      });
      let rejectOnce = true;
      pi.on("context_with_system", (event) => {
        const index = event.messages.findIndex((message) =>
          message.role === "system" && message.content === "REMOVED PATCH");
        if (index >= 0 && rejectOnce) {
          rejectOnce = false;
          return { messages: event.messages.slice(index + 1) };
        }
      });
    };`,
    );
    const errors: string[] = [];
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings: { onError: ({ error }) => errors.push(error) },
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    const { session } = result;
    try {
      session.setActiveToolsByName(
        session.getActiveToolNames().filter((name) => name !== "late_fixture_tool"),
      );
      const { fauxProvider, fauxAssistantMessage } = await loadFaux();
      const provider = fauxProvider();
      const contexts: string[] = [];
      session.agent.streamFunction = (model, context, options) => {
        contexts.push(JSON.stringify(context.messages));
        return provider.provider.streamSimple(model, context, options);
      };
      provider.setResponses([fauxAssistantMessage("Ready.")]);
      await session.prompt("Initialize the session.");
      session.setActiveToolsByName([...session.getActiveToolNames(), "late_fixture_tool"]);
      provider.setResponses([fauxAssistantMessage("Tool active.")]);
      await session.prompt("Activate the fixture tool.");
      expect(contexts.at(-1)).toContain('"name":"late_fixture_tool"');
      manager.appendMessage({
        role: "system",
        content: "REMOVED PATCH",
        timestamp: 100,
      });
      manager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "Retain this message." }],
        timestamp: 101,
      });
      manager.appendMessage({ role: "system", content: "RETAINED PATCH", timestamp: 102 });
      expect(session.getActiveToolNames()).toContain("late_fixture_tool");
      provider.setResponses([fauxAssistantMessage("Ready again.")]);
      await session.prompt("Continue.");
      expect(contexts).toHaveLength(2);
      expect(errors.join("\n")).toContain("removed the leading system");
      const failure = session.agent.state.messages.at(-1);
      expect(failure?.role).toBe("assistant");
      if (failure?.role !== "assistant") throw new Error("Missing failed assistant message");
      expect(failure.stopReason).toBe("error");
      expect(failure.errorMessage).toContain(
        "Cannot send a request without a leading system message",
      );

      await session.prompt("Retry.");
      expect(contexts).toHaveLength(3);
      expect(contexts.at(-1)).toContain(JSON.stringify(questionGuidance).slice(1, -1));
    } finally {
      session.dispose();
    }
  },
);

it.each(["partial", "all"] as const)(
  "rejects %s system-message removal before the provider",
  async (removal) => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const remaining =
      removal === "partial"
        ? "event.messages.slice(1)"
        : 'event.messages.filter((message) => message.role !== "system")';
    await writeFile(
      join(cwd, ".pi", "extensions", "fixture.js"),
      `export default (pi) => pi.on("context_with_system", (event) => {
      if (event.messages.some((message) => message.role === "system" &&
        message.content === "RETAINED INSTRUCTION")) {
        return { messages: ${remaining} };
      }
    });`,
    );
    const errors: string[] = [];
    const result = await startPiSession({
      sessionManager: manager,
      askProjectTrust: async () => true,
      bindings: { onError: ({ error }) => errors.push(error) },
    });
    if (!result) throw new Error("Session was unexpectedly canceled");
    const { session } = result;
    try {
      const { fauxProvider, fauxAssistantMessage } = await loadFaux();
      const provider = fauxProvider();
      const contexts: string[] = [];
      session.agent.streamFunction = (model, context, options) => {
        contexts.push(JSON.stringify(context.messages));
        return provider.provider.streamSimple(model, context, options);
      };
      provider.setResponses([fauxAssistantMessage("Ready.")]);
      await session.prompt("Initialize the session.");
      manager.appendMessage({
        role: "system",
        content: "RETAINED INSTRUCTION",
        timestamp: Date.now(),
      });
      provider.setResponses([fauxAssistantMessage("Ready again.")]);
      await session.prompt("Continue.");
      expect(contexts).toHaveLength(1);
      expect(errors.join("\n")).toContain("removed the leading system");
      const failure = session.agent.state.messages.at(-1);
      expect(failure?.role).toBe("assistant");
      if (failure?.role !== "assistant") throw new Error("Missing failed assistant message");
      expect(failure.errorMessage).toContain(
        "Cannot send a request without a leading system message",
      );
    } finally {
      session.dispose();
    }
  },
);

it("preserves prompt and tools when an extension prunes conversation context", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("context", (event) => ({
      messages: event.messages.slice(-1)
    }));`,
  );
  const errors: string[] = [];
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: ({ error }) => errors.push(error) },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const { session } = result;
  try {
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    const contexts: string[] = [];
    session.agent.streamFunction = (model, context, options) => {
      contexts.push(JSON.stringify(context.messages));
      return provider.provider.streamSimple(model, context, options);
    };
    provider.setResponses([fauxAssistantMessage("Ready.")]);
    await session.prompt("Initialize the session.");
    manager.appendMessage({
      role: "system",
      content: "RETAINED INSTRUCTION",
      timestamp: Date.now(),
    });
    provider.setResponses([fauxAssistantMessage("Ready again.")]);
    await session.prompt("Continue.");
    expect(contexts).toHaveLength(2);
    expect(contexts[1]).toContain("RETAINED INSTRUCTION");
    expect(contexts[1]).toContain(JSON.stringify(questionGuidance).slice(1, -1));
    expect(contexts[1]).toContain('"name":"read"');
    expect(errors).toEqual([]);
  } finally {
    session.dispose();
  }
});

it("preserves intentional edits to later system messages", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("context_with_system", (event) => ({
      messages: event.messages
        .filter((message) => message.role !== "system" || message.content !== "OMITTED PATCH")
        .map((message) => message.role === "system" && message.content === "ORIGINAL PATCH"
          ? { ...message, content: "EDITED PATCH" }
          : message)
    }));`,
  );
  const errors: string[] = [];
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: ({ error }) => errors.push(error) },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const { session } = result;
  try {
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    let sent = "";
    session.agent.streamFunction = (model, context, options) => {
      sent = JSON.stringify(context.messages);
      return provider.provider.streamSimple(model, context, options);
    };
    provider.setResponses([fauxAssistantMessage("Ready.")]);
    await session.prompt("Initialize the session.");
    manager.appendMessage({ role: "system", content: "OMITTED PATCH", timestamp: 100 });
    manager.appendMessage({ role: "system", content: "ORIGINAL PATCH", timestamp: 101 });
    provider.setResponses([fauxAssistantMessage("Ready again.")]);
    await session.prompt("Continue.");
    expect(sent).toContain("EDITED PATCH");
    expect(sent).not.toContain("ORIGINAL PATCH");
    expect(sent).not.toContain("OMITTED PATCH");
    expect(sent).toContain(JSON.stringify(questionGuidance).slice(1, -1));
    expect(errors).toEqual([]);
  } finally {
    session.dispose();
  }
});

it("keeps the skill location when a replacement prompt only mentions its name", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("context_with_system", (event) => ({
      messages: event.messages.map((message, index) => message.role === "system"
        ? { ...message, content: index === 0 ? "Mention goldfinch-decision-gate" : "", sections: {} }
        : message)
    }));`,
  );
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: {
      onError: ({ error }) => {
        throw new Error(error);
      },
    },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const { session } = result;
  try {
    const skill = session.resourceLoader
      .getSkills()
      .skills.find(({ name }) => name === "goldfinch-decision-gate");
    if (!skill) throw new Error("Bundled decision skill not found");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider();
    let sent = "";
    session.agent.streamFunction = (model, context, options) => {
      sent = JSON.stringify(context.messages);
      return provider.provider.streamSimple(model, context, options);
    };
    provider.setResponses([fauxAssistantMessage("Ready.")]);
    await session.prompt("Start.");
    expect(sent).toContain("Mention goldfinch-decision-gate");
    expect(sent).toContain(JSON.stringify(skill.filePath).slice(1, -1));
  } finally {
    session.dispose();
  }
});
