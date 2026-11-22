import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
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

it("observes a conflicting handoff command with active input and switch hooks", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const events: string[] = [];
  Reflect.set(globalThis, "__handoffConflictEvents", events);
  await writeFile(
    join(cwd, ".pi", "extensions", "conflict.js"),
    `
    export default (pi) => {
      pi.registerCommand("hand-off", { handler: async () => {
        globalThis.__handoffConflictEvents.push("command");
      } });
      pi.on("input", async () => {
        globalThis.__handoffConflictEvents.push("input");
        return { action: "continue" };
      });
      pi.on("session_before_switch", async () => {
        globalThis.__handoffConflictEvents.push("switch");
        return { cancel: true };
      });
    };
  `,
  );
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "Original", timestamp: 1 });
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
    if (!runtime?.model) throw new Error("Missing session model");
    expect(
      runtime.extensionRunner
        .getRegisteredCommands()
        .some((command) => command.invocationName === "hand-off"),
    ).toBe(true);
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider();
    faux.setResponses([fauxAssistantMessage("A generated prompt")]);
    runtime.agent.streamFunction = faux.provider.streamSimple;
    const result = await conversation.startHandoff(
      source.getSessionId(),
      { kind: "live" },
      "Continue",
    );
    expect(result.prompt).toBe("A generated prompt");
    const destination = await conversation.startHandoffDestination(
      source.getSessionId(),
      {
        provider: result.sourceSelection.provider,
        modelId: result.sourceSelection.id,
        thinkingLevel: result.sourceSelection.thinkingLevel,
      },
      async () => {
        throw new Error("A veto must not prepare a destination");
      },
      async () => {
        throw new Error("A veto must not finish a destination");
      },
    );
    expect(destination).toEqual({ status: "cancelled" });
    expect(events).toContain("input");
    expect(events).toContain("switch");
    expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
  } finally {
    await conversation.close();
    start.mockRestore();
    Reflect.deleteProperty(globalThis, "__handoffConflictEvents");
  }
});
