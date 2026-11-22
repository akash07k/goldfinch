import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { ProjectTrustStore, type AgentSession } from "@earendil-works/pi-coding-agent";
import { createConversation } from "../conversation";
import { freshHandoff } from "./handoff-fresh";
import * as piSession from "../../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../test-fixture";

afterEach(cleanupFixtures);

it("uses the chosen Pi writer model over text-only context without changing the source", async () => {
  const { manager, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  manager.appendMessage({
    role: "user",
    content: [
      { type: "text", text: "Visible request" },
      { type: "image", data: "private-image", mimeType: "image/png" },
    ],
    timestamp: 1,
  });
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
    const sourceModel = runtime.model;
    const modelProvider = runtime.modelRuntime.getProvider(sourceModel.provider);
    if (!modelProvider?.streamSimple) throw new Error("Missing model provider");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider({ provider: sourceModel.provider, api: sourceModel.api });
    faux.setResponses([fauxAssistantMessage("Editable handoff")]);
    let received = "";
    const stream = spyOn(modelProvider, "streamSimple").mockImplementation(
      (model, context, opts) => {
        received = JSON.stringify(context);
        return faux.provider.streamSimple(model, context, opts);
      },
    );
    try {
      const entries = structuredClone(manager.getEntries());
      const result = await freshHandoff(
        runtime,
        { provider: sourceModel.provider, id: sourceModel.id },
        "Continue the work",
        new AbortController().signal,
      );
      expect(result).toEqual({ prompt: "Editable handoff", truncated: false });
      expect(received).toContain("Visible request");
      expect(received).toContain("Continue the work");
      expect(received).not.toContain("private-image");
      expect(manager.getEntries()).toEqual(entries);
      expect(runtime.model).toBe(sourceModel);
      await rejects(
        freshHandoff(
          runtime,
          { provider: sourceModel.provider, id: "missing-writer" },
          "",
          new AbortController().signal,
        ),
        /Writer model .* is not available/,
      );
      faux.setResponses([
        fauxAssistantMessage("", { stopReason: "error", errorMessage: "Failed" }),
      ]);
      await rejects(freshHandoff(runtime, sourceModel, "", new AbortController().signal), /Failed/);
      faux.setResponses([fauxAssistantMessage("")]);
      await rejects(
        freshHandoff(runtime, sourceModel, "", new AbortController().signal),
        /empty prompt/,
      );
      const canceled = new AbortController();
      canceled.abort();
      await rejects(freshHandoff(runtime, sourceModel, "", canceled.signal), /canceled/);
    } finally {
      stream.mockRestore();
    }
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});
