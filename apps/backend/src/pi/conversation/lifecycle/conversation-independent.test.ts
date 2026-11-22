import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import type { ConversationEvent } from "contracts";
import { createConversation } from "../conversation";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("preserves Pi custom-message identities for immediate and queued messages", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("A response long enough to queue messages.")]);
  const original = piSession.startPiSession;
  let session: AgentSession | undefined;
  const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    original({
      ...options,
      bindings: (value) => {
        session = value;
        value.agent.streamFunction = provider.provider.streamSimple;
        return typeof options.bindings === "function" ? options.bindings(value) : options.bindings;
      },
    }),
  );
  const ids: string[] = [];
  const immediateSnapshots: string[][] = [];
  const errors: Error[] = [];
  let streaming!: () => void;
  const started = new Promise<void>((resolve) => {
    streaming = resolve;
  });
  const conversation = createConversation(
    (event) => {
      if (event.type !== "conversation-event") return;
      if (event.event.type === "message_update") streaming();
      if (
        event.event.type === "message_end" &&
        "message" in event.event &&
        typeof event.event.message === "object" &&
        event.event.message !== null &&
        "role" in event.event.message &&
        event.event.message.role === "custom"
      ) {
        if (!event.messageId) throw new Error("Missing custom message identity");
        ids.push(event.messageId);
        immediateSnapshots.push(
          conversation.snapshot().session?.entries.map((entry) => entry.id) ?? [],
        );
      }
    },
    (error) => errors.push(error),
  );
  const custom = { customType: "fixture", content: "same", display: true };
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!session) throw new Error("Missing session fixture");
    const first = session.sendCustomMessage(custom);
    const second = session.sendCustomMessage(custom);
    await Promise.all([first, second]);
    const run = session.prompt("fixture");
    await Promise.race([
      started,
      Bun.sleep(2000).then(() => {
        throw new Error("Timed out waiting for streaming");
      }),
    ]);
    await Promise.all([
      session.sendCustomMessage(custom, { triggerTurn: false }),
      session.sendCustomMessage(custom, { triggerTurn: false }),
    ]);
    await run;
    provider.setResponses([fauxAssistantMessage("Triggered response.")]);
    await session.sendCustomMessage(custom, { triggerTurn: true });
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    for (const [index, snapshot] of immediateSnapshots.slice(0, 4).entries()) {
      const id = ids[index];
      if (!id) throw new Error("Missing custom message identity");
      expect(snapshot).toContain(id);
    }
    const entries = conversation.snapshot().session?.entries ?? [];
    expect(
      entries
        .filter(
          ({ entry }) =>
            typeof entry === "object" &&
            entry !== null &&
            "type" in entry &&
            entry.type === "custom_message",
        )
        .map(({ id }) => id),
    ).toEqual(ids);
    expect(errors).toEqual([]);
  } finally {
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
    }
  }
});

it("documents that independent preflight without UI can be reported idle", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let arrived!: () => void;
  let release!: () => void;
  let finished!: () => void;
  const waiting = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const handled = new Promise<void>((resolve) => {
    finished = resolve;
  });
  Reflect.set(globalThis, "__goldfinchIndependentPreflight", { arrived, gate, finished });
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `
    export default (pi) => {
      pi.on("input", async () => {
        globalThis.__goldfinchIndependentPreflight.arrived();
        await globalThis.__goldfinchIndependentPreflight.gate;
        globalThis.__goldfinchIndependentPreflight.finished();
        return { action: "handled" };
      });
      pi.on("session_start", () => pi.sendUserMessage("Fixture"));
    };
  `,
  );
  const errors: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    await waiting;
    expect(conversation.snapshot().session?.idle).toBe(true);
    expect(conversation.prepareQuit()).toEqual([]);
    conversation.cancelQuit();
    release();
    await handled;
    expect(errors).toEqual([]);
  } finally {
    release();
    try {
      await conversation.close();
    } finally {
      Reflect.deleteProperty(globalThis, "__goldfinchIndependentPreflight");
    }
  }
});

it("documents that Stop can miss a composer prompt deferred by agent_settled", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let arrived!: () => void;
  let release!: () => void;
  let dispatched!: () => void;
  const waiting = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sent = new Promise<void>((resolve) => {
    dispatched = resolve;
  });
  Reflect.set(globalThis, "__goldfinchDeferredComposer", { arrived, gate });
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `
    export default (pi) => {
      pi.on("session_start", () => pi.sendMessage(
        { customType: "fixture", content: "start", display: true }, { triggerTurn: true }
      ));
      pi.on("agent_settled", async () => {
        globalThis.__goldfinchDeferredComposer.arrived();
        await globalThis.__goldfinchDeferredComposer.gate;
      });
    };
  `,
  );
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  provider.setResponses([
    fauxAssistantMessage("Fixture answer"),
    fauxAssistantMessage("Deferred composer answer"),
  ]);
  let calls = 0;
  const stream = provider.provider.streamSimple;
  provider.provider.streamSimple = (...args) => {
    if (++calls === 2) dispatched();
    return stream(...args);
  };
  const start = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    start({
      ...options,
      bindings: (session) => {
        session.agent.streamFunction = provider.provider.streamSimple;
        return typeof options.bindings === "function"
          ? options.bindings(session)
          : options.bindings;
      },
    }),
  );
  const errors: Error[] = [];
  const conversation = createConversation(
    () => {},
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    await waiting;
    await conversation.prompt(manager.getSessionId(), "Composer message");
    expect(conversation.snapshot().session?.idle).toBe(true);
    expect(conversation.prepareQuit()).toEqual([]);
    conversation.cancelQuit();
    await conversation.stop(manager.getSessionId());
    release();
    await Promise.race([
      sent,
      Bun.sleep(2000).then(() => {
        throw new Error("Deferred composer prompt was not dispatched");
      }),
    ]);
    expect(calls).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    release();
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
      Reflect.deleteProperty(globalThis, "__goldfinchDeferredComposer");
    }
  }
});

it("publishes busy and settled snapshots for work started outside the prompt route", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  provider.setResponses([fauxAssistantMessage("Fixture answer")]);
  const original = piSession.startPiSession;
  let session: AgentSession | undefined;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      session = result.session;
      session.agent.streamFunction = provider.provider.streamSimple;
    }
    return result;
  });

  const events: ConversationEvent[] = [];
  const errors: Error[] = [];
  const conversation = createConversation(
    (event) => events.push(event),
    (error) => errors.push(error),
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!session) throw new Error("Missing session fixture");
    await session.prompt("fixture");
    const deadline = Date.now() + 2000;
    while (true) {
      const index = events.findIndex(
        (event) => event.type === "conversation-event" && event.event.type === "agent_settled",
      );
      if (
        index >= 0 &&
        events
          .slice(index + 1)
          .some((event) => event.type === "conversation-state" && event.session?.idle === true)
      )
        break;
      if (Date.now() > deadline) throw new Error("Timed out waiting for a settled snapshot");
      await Bun.sleep(5);
    }
    const start = events.findIndex(
      (event) => event.type === "conversation-event" && event.event.type === "agent_start",
    );
    const settled = events.findIndex(
      (event) => event.type === "conversation-event" && event.event.type === "agent_settled",
    );
    expect(start).toBeGreaterThanOrEqual(0);
    expect(settled).toBeGreaterThan(start);
    expect(
      events
        .slice(start + 1, settled)
        .some((event) => event.type === "conversation-state" && event.session?.idle === false),
    ).toBe(true);
    expect(
      events
        .slice(settled + 1)
        .some((event) => event.type === "conversation-state" && event.session?.idle === true),
    ).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
    }
  }
});

it("observes extension-originated work while startup is still waiting for input", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `
    export default (pi) => pi.on("session_start", async (_event, ctx) => {
      pi.sendUserMessage("Startup message");
      await ctx.ui.input("Hold startup");
    });
  `,
  );
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Startup response")]);
  const original = piSession.startPiSession;
  const piEvents: string[] = [];
  let session: AgentSession | undefined;
  const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    original({
      ...options,
      bindings: (value) => {
        value.agent.streamFunction = provider.provider.streamSimple;
        value.subscribe((event) => piEvents.push(event.type));
        session = value;
        return typeof options.bindings === "function" ? options.bindings(value) : options.bindings;
      },
    }),
  );
  const events: ConversationEvent[] = [];
  const errors: Error[] = [];
  const conversation = createConversation(
    (event) => events.push(event),
    (error) => errors.push(error),
  );
  try {
    const opening = conversation.open(manager);
    const deadline = Date.now() + 2000;
    while (!piEvents.includes("agent_settled")) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for startup work");
      await Bun.sleep(5);
    }
    expect(conversation.snapshot().session?.status).toBe("starting");
    expect(
      events.some(
        (event) => event.type === "conversation-event" && event.event.type === "agent_settled",
      ),
    ).toBe(true);
    expect(
      events.some(
        (event) => event.type === "conversation-event" && event.event.type === "message_start",
      ),
    ).toBe(true);
    const starts = events.filter(
      (event) => event.type === "conversation-event" && event.event.type === "message_start",
    );
    const entries = conversation.snapshot().session?.entries ?? [];
    for (const event of starts) {
      if (event.type !== "conversation-event") throw new Error("Missing message event");
      expect(entries.some((entry) => entry.id === event.messageId)).toBe(true);
    }
    if (!session) throw new Error("Missing session fixture");
    provider.setResponses([fauxAssistantMessage("Long startup response that must be interrupted")]);
    const previousEvents = events.length;
    const active = session.prompt("More startup work");
    while (
      !events
        .slice(previousEvents)
        .some(
          (event) => event.type === "conversation-event" && event.event.type === "message_update",
        )
    ) {
      if (Date.now() > deadline) throw new Error("Timed out waiting for startup streaming");
      await Bun.sleep(5);
    }
    expect(conversation.snapshot().session?.idle).toBe(false);
    await session.steer("Queued startup steering");
    await session.followUp("Queued startup follow-up");
    expect(conversation.prepareQuit()).toEqual([
      { sessionId: manager.getSessionId(), cwd, name: "Startup message", queued: true },
    ]);
    conversation.cancelQuit();
    await conversation.stop(manager.getSessionId());
    await active;
    expect(await opening).toBe(true);
    expect(conversation.snapshot().session?.recalls).toEqual([
      expect.objectContaining({
        steering: ["Queued startup steering"],
        followUp: ["Queued startup follow-up"],
        uncertain: false,
      }),
    ]);
    const last = manager.getBranch().at(-1);
    expect(
      last?.type === "message" && last.message.role === "assistant" && last.message.stopReason,
    ).toBe("aborted");
    expect(errors).toEqual([]);
  } finally {
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
    }
  }
});

it("detaches the transcript and forgets a disposed session when binding fails", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const original = piSession.startPiSession;
  let detached = false;
  let session: AgentSession | undefined;
  const start = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    original({
      ...options,
      bindings: (value) => {
        session = value;
        const subscribe = value.subscribe.bind(value);
        spyOn(value, "subscribe").mockImplementation((listener) => {
          const unsubscribe = subscribe(listener);
          return () => {
            detached = true;
            unsubscribe();
          };
        });
        spyOn(value, "bindExtensions").mockRejectedValue(new Error("Fixture binding failure"));
        return typeof options.bindings === "function" ? options.bindings(value) : options.bindings;
      },
    }),
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    await rejects(conversation.open(manager), /Fixture binding failure/);
    expect(conversation.snapshot().session?.status).toBe("failed");
    expect(detached).toBe(true);
    if (!session) throw new Error("Missing session fixture");
    const abort = spyOn(session, "abort");
    await conversation.close();
    expect(abort).not.toHaveBeenCalled();
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});
