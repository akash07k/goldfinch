import { afterEach, expect, it, spyOn } from "bun:test";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../../conversation";
import * as piSession from "../../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../../test-fixture";

afterEach(cleanupFixtures);

it("shows shell results during a response and replaces them with Pi's ordered history", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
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
    if (!runtime?.model) throw new Error("Missing session model");
    const modelProvider = runtime.modelRuntime.getProvider(runtime.model.provider);
    if (!modelProvider?.streamSimple) throw new Error("Missing model provider");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const releaseResponse = Promise.withResolvers<void>();
    const faux = fauxProvider();
    faux.setResponses([
      async () => {
        await releaseResponse.promise;
        return fauxAssistantMessage("Response after shell commands.");
      },
      fauxAssistantMessage("Next response."),
    ]);
    const stream = spyOn(modelProvider, "streamSimple").mockImplementation(
      faux.provider.streamSimple,
    );
    try {
      let accepted!: () => void;
      const admission = new Promise<void>((resolve) => {
        accepted = resolve;
      });
      const response = conversation.prompt(manager.getSessionId(), "Question", accepted);
      await admission;
      expect(runtime.isStreaming).toBe(true);
      await conversation.prompt(manager.getSessionId(), "! echo included");
      await conversation.prompt(manager.getSessionId(), "!! echo excluded");
      const shellEntries = () =>
        conversation
          .snapshot()
          .session!.entries.filter(
            ({ entry }) =>
              entry &&
              typeof entry === "object" &&
              "message" in entry &&
              entry.message &&
              typeof entry.message === "object" &&
              "role" in entry.message &&
              entry.message.role === "bashExecution",
          );
      expect(shellEntries()).toHaveLength(2);
      expect(runtime.isStreaming).toBe(true);
      expect(
        manager
          .getBranch()
          .filter((entry) => entry.type === "message" && entry.message.role === "bashExecution"),
      ).toHaveLength(0);
      releaseResponse.resolve();
      await response;
      expect(shellEntries()).toHaveLength(2);
      expect(
        manager
          .getBranch()
          .filter((entry) => entry.type === "message" && entry.message.role === "bashExecution"),
      ).toHaveLength(2);
      await conversation.prompt(manager.getSessionId(), "Next");
      const modelInput = JSON.stringify(stream.mock.calls[1]?.[1]);
      expect(modelInput).toContain("echo included");
      expect(modelInput).not.toContain("echo excluded");
    } finally {
      releaseResponse.resolve();
      stream.mockRestore();
    }
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});
