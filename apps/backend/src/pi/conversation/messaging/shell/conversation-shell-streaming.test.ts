import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../../conversation";
import * as piSession from "../../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../../test-fixture";

afterEach(cleanupFixtures);

async function awaitAdmission(
  stage: () => string,
  admission: Promise<void>,
  response: Promise<unknown>,
) {
  const outcome = await Promise.race([
    admission.then(() => "admitted" as const),
    response.then(
      () => "completed" as const,
      (error: unknown) => Promise.reject(error),
    ),
  ]);
  if (outcome !== "admitted")
    throw new Error(`Response settled before admission while ${stage()}.`);
}

it("surfaces a response failure before admission", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "failure.js"),
    `export default (pi) => pi.registerCommand("fail", {
      handler: () => { throw new Error("controlled pre-admission failure"); }
    });`,
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    let accepted = false;
    const admission = Promise.withResolvers<void>();
    const response = conversation.prompt(manager.getSessionId(), "/fail", () => {
      accepted = true;
      admission.resolve();
    });
    await expect(
      awaitAdmission(
        () => "waiting for controlled response admission",
        admission.promise,
        response,
      ),
    ).rejects.toThrow("controlled pre-admission failure");
    expect(accepted).toBe(false);
  } finally {
    await conversation.close();
  }
});

it("shows shell results during a response and replaces them with Pi's ordered history", async () => {
  let stage = "fixture setup";
  const warning = setTimeout(
    () => console.error(`Shell streaming test is waiting at ${stage}.`),
    4_000,
  );
  try {
    const { cwd, agentDir, manager } = await fixture();
    stage = "fixture ready";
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
      stage = "opening conversation";
      expect(await conversation.open(manager)).toBe(true);
      stage = "conversation open";
      if (!runtime?.model) throw new Error("Missing session model");
      const modelProvider = runtime.modelRuntime.getProvider(runtime.model.provider);
      if (!modelProvider?.streamSimple) throw new Error("Missing model provider");
      stage = "loading faux provider";
      const { fauxProvider, fauxAssistantMessage } = await loadFaux();
      stage = "configuring faux responses";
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
        const admission = Promise.withResolvers<void>();
        stage = "starting response";
        const response = conversation.prompt(manager.getSessionId(), "Question", admission.resolve);
        stage = "waiting for response admission";
        await awaitAdmission(() => stage, admission.promise, response);
        stage = "response admitted";
        expect(runtime.isStreaming).toBe(true);
        stage = "running included shell command";
        await conversation.prompt(manager.getSessionId(), "! echo included");
        stage = "included shell command completed";
        stage = "running excluded shell command";
        await conversation.prompt(manager.getSessionId(), "!! echo excluded");
        stage = "excluded shell command completed";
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
        stage = "releasing response";
        releaseResponse.resolve();
        stage = "waiting for response completion";
        await response;
        stage = "response completed";
        expect(shellEntries()).toHaveLength(2);
        expect(
          manager
            .getBranch()
            .filter((entry) => entry.type === "message" && entry.message.role === "bashExecution"),
        ).toHaveLength(2);
        stage = "waiting for next response";
        await conversation.prompt(manager.getSessionId(), "Next");
        stage = "checking next response context";
        const modelInput = JSON.stringify(stream.mock.calls[1]?.[1]);
        expect(modelInput).toContain("echo included");
        expect(modelInput).not.toContain("echo excluded");
      } finally {
        releaseResponse.resolve();
        stream.mockRestore();
      }
    } finally {
      stage = "closing conversation";
      try {
        await conversation.close();
      } finally {
        start.mockRestore();
      }
    }
  } finally {
    clearTimeout(warning);
  }
});
