import { afterEach, expect, it, spyOn } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ProjectTrustStore,
  SessionManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { validateHandoffResult, validateSessionBranchResult } from "contracts";
import { createConversation } from "../../../pi/conversation/conversation";
import * as piSession from "../../../pi/sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../../pi/test-fixture";
import { branchRoutes } from "./branch-routes";

afterEach(cleanupFixtures);

it("generates a handoff without persisting its prompt or changing the source", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "Original", timestamp: 1 });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const errors: Error[] = [];
  const app = branchRoutes(
    conversation,
    () => undefined,
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected clear release");
    },
  );
  const post = (path: string, value: unknown) =>
    app.request(`http://localhost/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (options.sessionManager === source) runtime = result?.session;
    return result;
  });
  try {
    expect(await conversation.open(source)).toBe(true);
    if (!runtime?.model) throw new Error("Missing session model");
    const model = runtime.model;
    const provider = runtime.modelRuntime.getProvider(model.provider);
    if (!provider?.streamSimple) throw new Error("Missing model provider");
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const faux = fauxProvider({ provider: model.provider, api: model.api });
    faux.setResponses([fauxAssistantMessage("Editable handoff")]);
    const stream = spyOn(provider, "streamSimple").mockImplementation(faux.provider.streamSimple);
    try {
      const request = {
        sessionId: source.getSessionId(),
        writer: { kind: "fresh", provider: model.provider, id: model.id },
        instructions: "Continue",
      };
      expect((await post("handoff", { ...request, writer: { kind: "fresh" } })).status).toBe(400);
      const response = await post("handoff", request);
      expect(response.status).toBe(200);
      const result = validateHandoffResult(await response.json());
      expect(result.prompt).toBe("Editable handoff");
      const destinationRequest = {
        sessionId: result.sessionId,
        continuation: result.sourceSelection,
      };
      const badModel = await post("handoff/destination", {
        ...destinationRequest,
        continuation: { ...result.sourceSelection, id: "missing" },
      });
      expect(badModel.status).toBe(409);
      expect(await badModel.text()).toContain("Cannot restore model");
      const destinationResponse = await post("handoff/destination", destinationRequest);
      expect(destinationResponse.status).toBe(200);
      const destination = validateSessionBranchResult(await destinationResponse.json());
      if (destination.status !== "created") throw new Error("Destination canceled");
      expect(conversation.snapshot().session?.sessionId).toBe(source.getSessionId());
      expect(existsSync(join(root, "drafts"))).toBe(false);
      expect(existsSync(join(root, "unsent-draft.toml"))).toBe(false);
      expect(conversation.retainedManager(cwd, destination.sessionFile)?.getSessionId()).toBe(
        destination.sessionId,
      );
      expect(faux.state.callCount).toBe(1);
      expect(errors).toHaveLength(1);
    } finally {
      stream.mockRestore();
    }
  } finally {
    await conversation.close();
    start.mockRestore();
  }
});
