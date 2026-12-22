import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { join } from "node:path";
import {
  ProjectTrustStore,
  SessionManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("writes a handoff for a retained source without changing the current conversation", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "Original", timestamp: 1 });
  const other = SessionManager.create(cwd, join(root, "sessions"));
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (options.sessionManager === source) runtime = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(source)).toBe(true);
    if (!runtime) throw new Error("Missing session");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider();
    faux.setResponses([fauxAssistantMessage("Source handoff")]);
    runtime.agent.streamFunction = faux.provider.streamSimple;
    expect(await conversation.open(other)).toBe(true);
    const result = await conversation.startHandoff(source.getSessionId(), { kind: "live" }, "Next");
    expect(result.sessionId).toBe(source.getSessionId());
    expect(result.prompt).toBe("Source handoff");
    expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
    expect(JSON.stringify(other.getBranch())).not.toContain("Source handoff");
    expect(faux.state.callCount).toBe(1);
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("waits for the source turn and queue before writing a live handoff", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    runtime = result?.session;
    return result;
  });
  const responseStarted = Promise.withResolvers<void>();
  const releaseResponse = Promise.withResolvers<void>();
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing session");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider();
    faux.setResponses([
      async () => {
        responseStarted.resolve();
        await releaseResponse.promise;
        return fauxAssistantMessage("Source response held active");
      },
      fauxAssistantMessage("Queued response"),
      fauxAssistantMessage("Ready handoff"),
    ]);
    runtime.agent.streamFunction = faux.provider.streamSimple;
    const originalTurn = conversation.prompt(manager.getSessionId(), "Original");
    await responseStarted.promise;
    await conversation.prompt(manager.getSessionId(), "Queued", undefined, "followUp");
    const handoff = conversation.startHandoff(manager.getSessionId(), { kind: "live" }, "Continue");
    expect(conversation.snapshot().session?.canSend).toBe(false);
    expect(() => conversation.prompt(manager.getSessionId(), "Do not send")).toThrow("busy");
    releaseResponse.resolve();
    await originalTurn;
    const result = await handoff;
    expect(result.prompt).toBe("Ready handoff");
    expect(JSON.stringify(manager.getBranch())).toContain('"Queued"');
    expect(faux.state.callCount).toBe(3);
    expect(conversation.snapshot().session?.canSend).toBe(true);
  } finally {
    releaseResponse.resolve();
    await conversation.close();
    start.mockRestore();
  }
});

it("cancels a waiting handoff without stopping the source or its queue", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    runtime = result?.session;
    return result;
  });
  const responseStarted = Promise.withResolvers<void>();
  const releaseResponse = Promise.withResolvers<void>();
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing session");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider();
    faux.setResponses([
      async () => {
        responseStarted.resolve();
        await releaseResponse.promise;
        return fauxAssistantMessage("Source response held active");
      },
      fauxAssistantMessage("Queued response"),
    ]);
    runtime.agent.streamFunction = faux.provider.streamSimple;
    const originalTurn = conversation.prompt(manager.getSessionId(), "Original");
    await responseStarted.promise;
    await conversation.prompt(manager.getSessionId(), "Queued", undefined, "followUp");
    const canceled = rejects(
      conversation.startHandoff(manager.getSessionId(), { kind: "live" }, "Continue"),
      /canceled/,
    );
    const canceling = conversation.cancelHandoff(manager.getSessionId());
    releaseResponse.resolve();
    await canceling;
    await canceled;
    await originalTurn;
    expect(JSON.stringify(manager.getBranch())).toContain('"Queued"');
    expect(faux.state.callCount).toBe(2);
  } finally {
    releaseResponse.resolve();
    await conversation.close();
    start.mockRestore();
  }
});

it("keeps live handoff writing in its source when the user switches and cancels", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendMessage({ role: "user", content: "Original", timestamp: 1 });
  const other = SessionManager.create(cwd, join(root, "sessions"));
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (options.sessionManager === manager) runtime = result?.session;
    return result;
  });
  const responseStarted = Promise.withResolvers<void>();
  const releaseResponse = Promise.withResolvers<void>();
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing session");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider();
    faux.setResponses([
      async () => {
        responseStarted.resolve();
        await releaseResponse.promise;
        return fauxAssistantMessage("Response held while writing a handoff");
      },
    ]);
    runtime.agent.streamFunction = faux.provider.streamSimple;
    const canceled = rejects(
      conversation.startHandoff(manager.getSessionId(), { kind: "live" }, "Continue later"),
      /canceled/,
    );
    await responseStarted.promise;
    expect(conversation.snapshot().session?.canSend).toBe(false);
    expect(await conversation.open(other)).toBe(true);
    const canceling = conversation.cancelHandoff(manager.getSessionId());
    releaseResponse.resolve();
    await canceling;
    await canceled;
    expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
    expect(JSON.stringify(manager.getBranch())).toContain("Continue later");
  } finally {
    releaseResponse.resolve();
    await conversation.close();
    start.mockRestore();
  }
});

it("allows source activity during a fresh handoff and returns the result after switching", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  manager.appendMessage({ role: "user", content: "Original", timestamp: 1 });
  const other = SessionManager.create(cwd, join(root, "sessions"));
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (options.sessionManager === manager) runtime = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime?.model) throw new Error("Missing session model");
    const model = runtime.model;
    const sourceBranch = structuredClone(manager.getBranch());
    const provider = runtime.modelRuntime.getProvider(model.provider);
    if (!provider?.streamSimple) throw new Error("Missing model provider");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider({
      provider: model.provider,
      api: model.api,
      tokensPerSecond: 20,
      tokenSize: { min: 1, max: 1 },
    });
    const releaseResponse = Promise.withResolvers<void>();
    faux.setResponses([
      async () => {
        await releaseResponse.promise;
        return fauxAssistantMessage("Background handoff");
      },
    ]);
    let arrived!: () => void;
    const streaming = new Promise<void>((resolve) => (arrived = resolve));
    const stream = spyOn(provider, "streamSimple").mockImplementation((...args) => {
      arrived();
      return faux.provider.streamSimple(...args);
    });
    try {
      const handoff = conversation.startHandoff(
        manager.getSessionId(),
        { kind: "fresh", provider: model.provider, id: model.id },
        "Continue",
      );
      await streaming;
      expect(conversation.snapshot().session?.canSend).toBe(true);
      expect(await conversation.open(other)).toBe(true);
      releaseResponse.resolve();
      const result = await handoff;
      expect(result.prompt).toBe("Background handoff");
      expect(result.sourceSelection).toEqual({
        provider: model.provider,
        id: model.id,
        thinkingLevel: runtime.thinkingLevel,
      });
      expect(conversation.snapshot().session?.sessionId).toBe(other.getSessionId());
      expect(manager.getBranch()).toEqual(sourceBranch);
    } finally {
      releaseResponse.resolve();
      stream.mockRestore();
    }
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});
