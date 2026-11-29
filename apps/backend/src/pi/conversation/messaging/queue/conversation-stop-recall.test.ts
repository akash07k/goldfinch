import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { createConversation } from "../../conversation";
import * as piSession from "../../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../../test-fixture";

afterEach(cleanupFixtures);

it("acknowledges and recalls a queued prompt admitted while Stop is settling", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  let releaseInput!: () => void;
  let markInput!: () => void;
  const heldInput = new Promise<void>((resolve) => (markInput = resolve));
  const inputGate = new Promise<void>((resolve) => (releaseInput = resolve));
  Reflect.set(globalThis, "__goldfinchStopRecall", { heldInput: markInput, inputGate });
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("input", async (event) => {
      if (event.text === "late steering") {
        globalThis.__goldfinchStopRecall.heldInput();
        await globalThis.__goldfinchStopRecall.inputGate;
      }
      return { action: "continue" };
    });`,
  );
  const manager = SessionManager.create(cwd, join(root, "queue"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 5, tokenSize: { min: 1, max: 1 } });
  provider.setResponses([fauxAssistantMessage("Long enough to remain streaming")]);
  const original = piSession.startPiSession;
  let runtime: AgentSession | undefined;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      runtime = result.session;
      runtime.agent.streamFunction = provider.provider.streamSimple;
    }
    return result;
  });
  let markStreaming!: () => void;
  const streaming = new Promise<void>((resolve) => (markStreaming = resolve));
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-event" && event.event.type === "message_update")
        markStreaming();
    },
    () => {},
  );
  let releaseAbort!: () => void;
  let markAbort!: () => void;
  const aborting = new Promise<void>((resolve) => (markAbort = resolve));
  const abortGate = new Promise<void>((resolve) => (releaseAbort = resolve));
  try {
    expect(await conversation.open(manager)).toBe(true);
    const running = conversation.prompt(manager.getSessionId(), "initial");
    await streaming;
    if (!runtime) throw new Error("Missing runtime");
    await conversation.prompt(manager.getSessionId(), "early follow-up", undefined, "followUp");
    let acknowledged = 0;
    const late = conversation.prompt(manager.getSessionId(), "late steering", () => acknowledged++);
    await heldInput;
    const originalAbort = runtime.abort.bind(runtime);
    const abort = spyOn(runtime, "abort").mockImplementation(async () => {
      markAbort();
      await abortGate;
      await originalAbort();
    });
    try {
      const stopping = conversation.stop(manager.getSessionId());
      await aborting;
      expect(runtime.getFollowUpMessages()).toEqual([]);
      expect(conversation.snapshot().session?.recalls).toEqual([]);
      expect(conversation.snapshot().session?.activity).toBe("stopping");
      releaseInput();
      await late;
      expect(acknowledged).toBe(1);
      releaseAbort();
      const [recallId] = await Promise.all([stopping, running]);
      expect(conversation.snapshot().session?.recalls).toEqual([
        expect.objectContaining({
          id: recallId,
          steering: ["late steering"],
          followUp: ["early follow-up"],
          uncertain: false,
        }),
      ]);
      expect(recallId).toBeTruthy();
    } finally {
      abort.mockRestore();
    }
  } finally {
    releaseInput();
    releaseAbort();
    await conversation.close();
    start.mockRestore();
    Reflect.deleteProperty(globalThis, "__goldfinchStopRecall");
  }
});
