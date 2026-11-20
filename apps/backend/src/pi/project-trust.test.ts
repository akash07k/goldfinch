import { afterEach, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createInputRequests } from "./extensions/input";
import { projectTrustPrompt } from "./conversation/lifecycle/conversation-project-trust";
import { createConversationRuntime } from "./conversation/lifecycle/conversation-runtime";
import { resolveProjectTrust } from "./sessions/trust";
import { cleanupFixtures, fixture } from "./test-fixture";
import { isProjectTrusted } from "./project-trust";

afterEach(cleanupFixtures);

it("does not grant trust to a resource-free project without an explicit decision", async () => {
  const { cwd, agentDir } = await fixture();
  expect(isProjectTrusted(cwd, agentDir)).toBe(false);
  expect(isProjectTrusted(cwd, agentDir, true)).toBe(true);
});

it("honors current saved and default trust decisions", async () => {
  const { cwd, agentDir } = await fixture();
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProjectTrust: "never" }),
  );
  expect(isProjectTrusted(cwd, agentDir)).toBe(false);
  expect(isProjectTrusted(cwd, agentDir, true)).toBe(true);
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProjectTrust: "always" }),
  );
  expect(isProjectTrusted(cwd, agentDir)).toBe(true);
  const store = new ProjectTrustStore(agentDir);
  store.set(cwd, false);
  expect(isProjectTrusted(cwd, agentDir, true)).toBe(false);
  store.set(cwd, true);
  expect(isProjectTrusted(cwd, agentDir)).toBe(true);
  expect(isProjectTrusted(cwd, agentDir, false)).toBe(false);
});

it("reports invalid settings instead of assuming a default", async () => {
  const { cwd, agentDir } = await fixture();
  await writeFile(join(agentDir, "settings.json"), "{invalid");
  expect(() => isProjectTrusted(cwd, agentDir)).toThrow("Cannot load global Pi settings");
});

it.each([
  ["trust-session", true],
  ["deny-session", false],
] as const)("retains the explicit %s decision only for the session", async (answer, trusted) => {
  const { cwd, agentDir, manager } = await fixture();
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
  let notify!: () => void;
  const requested = new Promise<void>((resolve) => (notify = resolve));
  const inputs = createInputRequests(manager.getSessionId(), notify);
  const record = createConversationRuntime(manager, inputs, () => {}, false);
  const response = resolveProjectTrust(cwd, agentDir, projectTrustPrompt(record));
  await requested;
  const request = inputs.pending()[0]!;
  inputs.respond(manager.getSessionId(), request.id, answer);
  expect(await response).toBe(trusted);
  expect(record.sessionProjectTrust).toBe(trusted);
  expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
  expect(isProjectTrusted(cwd, agentDir, record.sessionProjectTrust)).toBe(trusted);
});
