import { afterEach, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { createConversation } from "./conversation";
import * as piSession from "../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";

afterEach(cleanupFixtures);

it("routes concurrent prompts to their retained sessions", async () => {
  const { cwd, agentDir, root } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "sessions"));
  const second = SessionManager.create(cwd, join(root, "sessions"));
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const firstProvider = fauxProvider();
  const secondProvider = fauxProvider();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  firstProvider.setResponses([
    async () => {
      entered.resolve();
      await release.promise;
      return fauxAssistantMessage("First answer");
    },
  ]);
  secondProvider.setResponses([fauxAssistantMessage("Second answer")]);
  const original = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    original({
      ...options,
      bindings: (session) => {
        session.agent.streamFunction =
          options.sessionManager.getSessionId() === first.getSessionId()
            ? firstProvider.provider.streamSimple
            : secondProvider.provider.streamSimple;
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
    expect(await conversation.open(first)).toBe(true);
    expect(await conversation.open(second)).toBe(true);
    const firstPrompt = conversation.prompt(first.getSessionId(), "First question");
    await Promise.race([
      entered.promise,
      Bun.sleep(2000).then(() => {
        throw new Error("Timed out waiting for the first provider");
      }),
    ]);
    await conversation.prompt(second.getSessionId(), "Second question");
    expect(firstProvider.state.callCount).toBe(1);
    expect(secondProvider.state.callCount).toBe(1);
    release.resolve();
    await firstPrompt;

    expect(JSON.stringify(first.getBranch())).toContain("First answer");
    expect(JSON.stringify(first.getBranch())).not.toContain("Second answer");
    expect(JSON.stringify(second.getBranch())).toContain("Second answer");
    expect(JSON.stringify(second.getBranch())).not.toContain("First answer");
    expect(conversation.snapshot().session?.sessionId).toBe(second.getSessionId());
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    try {
      await conversation.close();
    } finally {
      spy.mockRestore();
    }
  }
});
