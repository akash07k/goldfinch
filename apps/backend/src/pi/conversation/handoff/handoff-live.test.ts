import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, type AgentSession } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { liveHandoff } from "./handoff-live";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("writes in the source conversation and reports failed writing turns", async () => {
  const { manager, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  manager.appendMessage({ role: "user", content: "Existing conversation", timestamp: 1 });
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    runtime = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing session");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider({ tokensPerSecond: 50, tokenSize: { min: 1, max: 1 } });
    faux.setResponses([
      fauxAssistantMessage("Draft handoff"),
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "Writing failed" }),
    ]);
    runtime.agent.streamFunction = faux.provider.streamSimple;
    expect(await liveHandoff(runtime, "Continue here", new AbortController().signal)).toEqual({
      prompt: "Draft handoff",
    });
    const entries = JSON.stringify(manager.getBranch());
    expect(entries).toContain("Existing conversation");
    expect(entries).toContain("Continue here");
    expect(entries).toContain("Draft handoff");
    await rejects(
      liveHandoff(runtime, "Try again", new AbortController().signal),
      /Writing failed/,
    );
    expect(JSON.stringify(manager.getBranch())).toContain("Try again");
    faux.setResponses([fauxAssistantMessage("Long enough to cancel during the writing turn")]);
    let notifyStreaming!: () => void;
    const streaming = new Promise<void>((resolve) => (notifyStreaming = resolve));
    const unsubscribe = runtime.subscribe((event) => {
      if (event.type === "message_update") notifyStreaming();
    });
    const controller = new AbortController();
    const cancelled = rejects(liveHandoff(runtime, "Cancel this", controller.signal), /canceled/);
    await streaming;
    controller.abort();
    await runtime.abort();
    await cancelled;
    unsubscribe();
    expect(JSON.stringify(manager.getBranch())).toContain("Cancel this");
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});

it("reapplies cancellation after a pending input hook settles", async () => {
  const { manager, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let release!: () => void;
  let arrived!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const entered = new Promise<void>((resolve) => (arrived = resolve));
  Reflect.set(globalThis, "__handoffInputHook", { gate, arrived });
  await writeFile(
    join(cwd, ".pi", "extensions", "handoff-input.js"),
    `export default (pi) => pi.on("input", async () => {
      globalThis.__handoffInputHook.arrived();
      await globalThis.__handoffInputHook.gate;
      return { action: "continue" };
    });`,
  );
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    runtime = result?.session;
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing session");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider();
    faux.setResponses([fauxAssistantMessage("Must not finish")]);
    let requestAborted: boolean | undefined;
    runtime.agent.streamFunction = (model, context, options) => {
      requestAborted = options?.signal?.aborted;
      return faux.provider.streamSimple(model, context, options);
    };
    const controller = new AbortController();
    const cancelled = rejects(
      liveHandoff(runtime, "Test cancellation", controller.signal),
      /canceled/,
    );
    await entered;
    controller.abort();
    const stopping = runtime.abort();
    release();
    await stopping;
    await cancelled;
    if (faux.state.callCount) expect(requestAborted).toBe(true);
    faux.setResponses([fauxAssistantMessage("Next handoff")]);
    expect(await liveHandoff(runtime, "Try again", new AbortController().signal)).toEqual({
      prompt: "Next handoff",
    });
  } finally {
    release();
    await conversation.close();
    start.mockRestore();
    Reflect.deleteProperty(globalThis, "__handoffInputHook");
  }
});
