import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type AgentSession, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validatePiSettingsSaveResult, validatePiSettingsState } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import * as piSession from "../../pi/sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../../pi/test-fixture";
import { providerDefaultsRoute } from "./provider-defaults-route";
import { createProviderSetupService } from "./provider-setup-service";

afterEach(cleanupFixtures);

it("applies image blocking and preserves Pi's tool-result placeholder", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.registerTool({
      name: "image_fixture", label: "Image fixture", description: "Return an image",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        return { content: [{ type: "image", mimeType: "image/png", data: "fixture" }], details: {} };
      }
    });`,
  );
  new ProjectTrustStore(agentDir).set(cwd, true);
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider();
  provider.setResponses([
    fauxAssistantMessage(
      [{ type: "toolCall", id: "image-call", name: "image_fixture", arguments: {} }],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Finished."),
  ]);
  const contexts: string[] = [];
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) {
      runtime = result.session;
      runtime.agent.streamFunction = (model, context, streamOptions) => {
        contexts.push(JSON.stringify(context));
        return provider.provider.streamSimple(model, context, streamOptions);
      };
    }
    return result;
  });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const service = createProviderSetupService(root, async () => {});
  const route = providerDefaultsRoute(service, conversation);
  const request = (body: unknown) =>
    route.request("/pi-settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing Pi runtime");
    const target = {
      scope: "project" as const,
      project: { kind: "selected" as const, sessionId: manager.getSessionId() },
    };
    const load = { action: "load" as const, target, field: "images.blockImages" as const };
    const state = validatePiSettingsState(await (await request(load)).json());
    const saved = await request({
      ...load,
      action: "save",
      revisions: state.revisions,
      projectTrust: state.projectTrust,
      value: true,
    });
    expect(validatePiSettingsSaveResult(await saved.json()).application).toBe("applied");
    await runtime.prompt("Use the fixture tool.");
    expect(provider.state.callCount).toBe(2);
    expect(contexts[1]).toContain("Image reading is disabled.");
    expect(contexts[1]).not.toContain('"data":"fixture"');
    expect(JSON.stringify(manager.getBranch())).toContain('"data":"fixture"');
  } finally {
    await conversation.close();
    await service.close();
    spy.mockRestore();
  }
});
