import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createConversationAnnouncements } from "contracts";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

describe("conversation quit coordination", () => {
  it("reports a pending Stop as active in foreground, background, and Quit", async () => {
    const { cwd, agentDir, root } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const first = SessionManager.create(cwd, join(root, "first"));
    const second = SessionManager.create(cwd, join(root, "second"));
    const original = piSession.startPiSession;
    let session: AgentSession | undefined;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (!session) session = result?.session;
      return result;
    });
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await conversation.open(first)).toBe(true);
      if (!session) throw new Error("Missing session");
      spyOn(session, "abort").mockImplementation(async () => {
        entered.resolve();
        await release.promise;
      });
      const stopping = conversation.stop(first.getSessionId());
      await entered.promise;
      expect(conversation.snapshot().session).toMatchObject({ idle: false, activity: "stopping" });
      expect(await conversation.open(second)).toBe(true);
      expect(conversation.snapshot().background?.[0]).toMatchObject({
        sessionId: first.getSessionId(),
        idle: false,
      });
      expect(conversation.prepareQuit()).toEqual([{ sessionId: first.getSessionId(), cwd }]);
      conversation.cancelQuit();
      release.resolve();
      await stopping;
      expect(conversation.snapshot().background?.[0]?.idle).toBe(true);
    } finally {
      release.resolve();
      try {
        await conversation.close();
      } finally {
        start.mockRestore();
      }
    }
  });

  it("waits for credential writes from every retained session after shutdown", async () => {
    const { cwd, agentDir, root } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const first = SessionManager.create(cwd, join(root, "first"));
    const second = SessionManager.create(cwd, join(root, "second"));
    const sessions: AgentSession[] = [];
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) sessions.push(result.session);
      return result;
    });
    const conversation = createConversation(
      () => {},
      () => {},
    );
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let enter = () => {};
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const disposed = new Set<AgentSession>();
    let closing: Promise<void> | undefined;
    try {
      expect(await conversation.open(first)).toBe(true);
      expect(await conversation.open(second)).toBe(true);
      expect(sessions).toHaveLength(2);
      const settled: AgentSession[] = [];
      for (const session of sessions) {
        const dispose = session.dispose.bind(session);
        spyOn(session, "dispose").mockImplementation(() => {
          disposed.add(session);
          dispose();
        });
        spyOn(session.modelRuntime, "settleCredentialWrites").mockImplementation(async () => {
          expect(disposed.size).toBe(2);
          settled.push(session);
          if (settled.length === 2) enter();
          await pending;
        });
      }
      let finished = false;
      closing = conversation.close().then(() => {
        finished = true;
      });
      await Promise.race([
        entered,
        Bun.sleep(2000).then(() => {
          throw new Error("Quit did not wait for both credential stores");
        }),
      ]);
      expect(settled).toHaveLength(2);
      expect(finished).toBe(false);
      release();
      await closing;
      expect(finished).toBe(true);
    } finally {
      release();
      try {
        await (closing ?? conversation.close());
      } finally {
        start.mockRestore();
      }
    }
  });

  it("propagates a credential settlement failure instead of completing Quit", async () => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      if (result) {
        spyOn(result.session.modelRuntime, "settleCredentialWrites").mockRejectedValue(
          new Error("Credential settlement failed"),
        );
      }
      return result;
    });
    const conversation = createConversation(
      () => {},
      () => {},
    );
    let closing: Promise<void> | undefined;
    try {
      expect(await conversation.open(manager)).toBe(true);
      closing = conversation.close();
      await rejects(closing, /Cannot finish waiting for Pi credential writes/);
    } finally {
      try {
        if (!closing) await conversation.close();
      } finally {
        start.mockRestore();
      }
    }
  });

  it("waits for credential writes from a session released and forgotten after deletion", async () => {
    const { cwd, agentDir, root } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd, join(root, "deleted"));
    manager.appendMessage({ role: "user", content: "History", timestamp: Date.now() });
    const sessionFile = manager.getSessionFile()!;
    let session: AgentSession | undefined;
    const original = piSession.startPiSession;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await original(options);
      session = result?.session;
      return result;
    });
    const conversation = createConversation(
      () => {},
      () => {},
    );
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let closing: Promise<void> | undefined;
    try {
      expect(await conversation.open(manager)).toBe(true);
      if (!session) throw new Error("Missing session");
      const settle = spyOn(session.modelRuntime, "settleCredentialWrites").mockImplementation(
        async () => {
          entered.resolve();
          await release.promise;
        },
      );
      const id = manager.getSessionId();
      const token = conversation.prepareDeletion(sessionFile, id);
      for (let count = 0; count < 200; count++) {
        if (conversation.deletionStatus(token).status !== "pending") break;
        await Bun.sleep(5);
      }
      expect(conversation.deletionStatus(token).status).toBe("ready");
      conversation.claimDeletion(token, sessionFile, id);
      await unlink(sessionFile);
      conversation.forgetDeleted(token);
      conversation.finishDeletion(token);
      expect(conversation.hasRetained(id)).toBe(false);
      let finished = false;
      closing = conversation.close().then(() => {
        finished = true;
      });
      await Promise.race([
        entered.promise,
        Bun.sleep(2000).then(() => {
          throw new Error("Quit did not wait for the deleted session's credential store");
        }),
      ]);
      expect(settle).toHaveBeenCalledTimes(1);
      expect(finished).toBe(false);
      release.resolve();
      await closing;
      expect(finished).toBe(true);
    } finally {
      release.resolve();
      try {
        await (closing ?? conversation.close());
      } finally {
        start.mockRestore();
      }
    }
  });

  it("blocks opening while idle Quit is pending and restores admission on Cancel", async () => {
    const { cwd, agentDir, manager } = await fixture();
    new ProjectTrustStore(agentDir).set(cwd, true);
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(conversation.prepareQuit()).toEqual([]);
      expect(() => conversation.open(manager)).toThrow(/quit/i);
      conversation.cancelQuit();
      expect(await conversation.open(manager)).toBe(true);
      expect(conversation.snapshot().session?.idle).toBe(true);
    } finally {
      await conversation.close();
    }
  });

  it("reports startup and pending input as active, and leaves them running on Cancel", async () => {
    const { cwd, agentDir, manager } = await fixture();
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      const opening = conversation.open(manager);
      expect(conversation.prepareQuit()).toEqual([
        {
          sessionId: manager.getSessionId(),
          cwd,
        },
      ]);
      conversation.cancelQuit();
      while (!conversation.snapshot().session?.inputs.length) await Bun.sleep(5);
      expect(conversation.prepareQuit()).toEqual([
        {
          sessionId: manager.getSessionId(),
          cwd,
        },
      ]);
      conversation.cancelQuit();
      const request = conversation.snapshot().session!.inputs[0]!;
      conversation.respond({ sessionId: request.sessionId, id: request.id, value: true });
      expect(await opening).toBe(true);
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBe(true);
    } finally {
      await conversation.close();
    }
  });

  it("cancels pending input on Stop without saving a trust decision", async () => {
    const { cwd, agentDir, manager } = await fixture();
    const conversation = createConversation(
      () => {},
      () => {},
    );
    try {
      const opening = conversation.open(manager);
      while (!conversation.snapshot().session?.inputs.length) await Bun.sleep(5);
      await conversation.stop(manager.getSessionId());
      expect(await opening).toBe(false);
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
    } finally {
      await conversation.close();
    }
  });

  it("stops Pi streaming and tools while retaining partial history and real outcomes", async () => {
    const { cwd, agentDir, root } = await fixture();
    const manager = SessionManager.create(cwd, join(root, "sessions"));
    new ProjectTrustStore(agentDir).set(cwd, true);
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const streamingProvider = fauxProvider({
      tokensPerSecond: 100,
      tokenSize: { min: 1, max: 1 },
    });
    streamingProvider.setResponses([fauxAssistantMessage("partial response continues")]);
    const startPiSession = piSession.startPiSession;
    let session: AgentSession | undefined;
    const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
      const result = await startPiSession(options);
      if (!result) return result;
      session = result.session;
      session.agent.streamFunction = streamingProvider.provider.streamSimple;
      return result;
    });
    const errors: Error[] = [];
    const toolEnds: Array<{ type: string }> = [];
    const spoken: string[] = [];
    const announcements = createConversationAnnouncements((message) => spoken.push(message));
    announcements.setFeedback({ events: { tools: { speech: true } } });
    let partialReceived = () => {};
    const streaming = new Promise<void>((resolve) => {
      partialReceived = resolve;
    });
    const conversation = createConversation(
      (event) => {
        announcements.receive(event);
        if (
          event.type === "conversation-event" &&
          event.event.type === "message_update" &&
          "assistantMessageEvent" in event.event &&
          typeof event.event.assistantMessageEvent === "object" &&
          event.event.assistantMessageEvent !== null &&
          "type" in event.event.assistantMessageEvent &&
          event.event.assistantMessageEvent.type === "text_delta"
        ) {
          partialReceived();
        }
        if (event.type === "conversation-event" && event.event.type === "tool_execution_end") {
          toolEnds.push(event.event);
        }
      },
      (error) => errors.push(error),
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      if (!session) throw new Error("Pi session was not captured");
      const prompting = conversation.prompt(manager.getSessionId(), "hello");
      await Promise.race([
        streaming,
        Bun.sleep(4000).then(() => {
          throw new Error("Pi did not start streaming");
        }),
      ]);
      expect(conversation.prepareQuit()).toEqual([
        { sessionId: manager.getSessionId(), cwd, name: "hello" },
      ]);
      conversation.cancelQuit();
      expect(session.isIdle).toBe(false);
      await conversation.stop(manager.getSessionId());
      await prompting;
      expect(session.isIdle).toBe(true);
      const messages = manager.getBranch().filter((entry) => entry.type === "message");
      expect(messages.map((entry) => entry.message.role)).toEqual(["system", "user", "assistant"]);
      const assistant = messages.at(-1)?.message;
      if (assistant?.role !== "assistant" || assistant.content[0]?.type !== "text") {
        throw new Error("Missing partial assistant text");
      }
      expect(assistant.stopReason).toBe("aborted");
      expect(assistant.content[0].text.startsWith("part")).toBe(true);
      expect(assistant.content[0].text.length).toBeLessThan("partial response continues".length);
      const sessionFile = manager.getSessionFile();
      if (!sessionFile) throw new Error("Pi did not persist the session");
      const restored = SessionManager.open(sessionFile).getBranch().at(-1);
      expect(restored).toMatchObject({ type: "message", message: messages.at(-1)?.message });

      let toolStarted = () => {};
      const toolRunning = new Promise<void>((resolve) => {
        toolStarted = resolve;
      });
      session.agent.toolExecution = "sequential";
      const toolProvider = fauxProvider();
      toolProvider.setResponses([
        fauxAssistantMessage(
          [
            {
              type: "toolCall",
              id: "active",
              name: "bash",
              arguments: { command: "echo fixture" },
            },
            {
              type: "toolCall",
              id: "waiting",
              name: "bash",
              arguments: { command: "echo fixture" },
            },
          ],
          { stopReason: "toolUse" },
        ),
      ]);
      session.agent.streamFunction = (model, context, options) => {
        const bash = session?.agent.state.tools.find((tool) => tool.name === "bash");
        if (!bash) throw new Error("Missing Pi bash tool");
        bash.execute = async (_id, _args, signal) => {
          if (!signal) throw new Error("Missing tool abort signal");
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("Fixture tool interrupted")), {
              once: true,
            });
            toolStarted();
          });
          return { content: [], details: {} };
        };
        return toolProvider.provider.streamSimple(model, context, options);
      };
      const toolPrompt = conversation.prompt(manager.getSessionId(), "run tools");
      await Promise.race([
        toolRunning,
        toolPrompt.then(() => {
          throw new Error(`Pi finished before starting the tool: ${JSON.stringify(toolEnds)}`);
        }),
        Bun.sleep(2000).then(() => {
          throw new Error("Pi did not start the tool");
        }),
      ]);
      await conversation.stop(manager.getSessionId());
      await toolPrompt;
      expect(toolEnds).toEqual([
        expect.objectContaining({
          toolCallId: "active",
          isError: true,
          result: expect.objectContaining({
            content: [{ type: "text", text: "Fixture tool interrupted" }],
          }),
        }),
        expect.objectContaining({
          toolCallId: "waiting",
          isError: true,
          result: expect.objectContaining({
            content: [{ type: "text", text: "Operation aborted" }],
          }),
        }),
      ]);
      expect(spoken).toContain("Tool bash started.");
      expect(
        spoken.filter(
          (message) =>
            message === "Session hello: Tool bash ended with an error or was interrupted.",
        ),
      ).toHaveLength(2);
      expect(spoken).not.toContain("Tool bash finished.");
      const toolResults = SessionManager.open(sessionFile)
        .getBranch()
        .flatMap((entry) =>
          entry.type === "message" && entry.message.role === "toolResult" ? [entry.message] : [],
        );
      expect(toolResults).toMatchObject([
        { toolCallId: "active", isError: true, content: [{ text: "Fixture tool interrupted" }] },
        { toolCallId: "waiting", isError: true, content: [{ text: "Operation aborted" }] },
      ]);
      expect(errors).toEqual([]);
    } finally {
      try {
        await conversation.close();
      } finally {
        start.mockRestore();
      }
    }
  });
});
