import { afterEach, expect, it } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import { cleanupFixtures, fixture } from "../test-fixture";
import { createChatWorkspaces } from "./chat-workspace";
import { activatePiProfile, validateProfileChoice } from "./pi-profile";
import { startPiSession } from "./session";

afterEach(cleanupFixtures);

it("uses the managed profile until backend shutdown", async () => {
  const { root } = await fixture();
  delete process.env.PI_CODING_AGENT_DIR;
  const profile = await activatePiProfile(root, { kind: "managed" });
  try {
    expect(profile.activeDirectory).toBe(join(root, "pi-profile"));
    expect(profile.overridden).toBe(false);
    expect(getAgentDir()).toBe(profile.activeDirectory);
  } finally {
    profile.release();
  }
  expect(process.env.PI_CODING_AGENT_DIR).toBeUndefined();
});

it("preserves an explicit environment profile even when another choice is saved", async () => {
  const { root, agentDir } = await fixture();
  const profile = await activatePiProfile(root, { kind: "managed" });
  try {
    expect(profile.overridden).toBe(true);
    expect(profile.activeDirectory).toBe(agentDir);
    expect(getAgentDir()).toBe(agentDir);
  } finally {
    profile.release();
  }
  expect(process.env.PI_CODING_AGENT_DIR).toBe(agentDir);
});

it("resolves a relative environment profile without changing the environment override", async () => {
  const { root } = await fixture();
  const directory = ".";
  process.env.PI_CODING_AGENT_DIR = directory;
  const profile = await activatePiProfile(root, { kind: "managed" });
  try {
    expect(profile.activeDirectory).toBe(process.cwd());
    expect(profile.overridden).toBe(true);
    expect(process.env.PI_CODING_AGENT_DIR).toBe(directory);
  } finally {
    profile.release();
  }
});

it("uses the selected profile for chat resources without copying credentials", async () => {
  const { root } = await fixture();
  delete process.env.PI_CODING_AGENT_DIR;
  const profile = await activatePiProfile(root, { kind: "managed" });
  try {
    const auth = join(profile.activeDirectory, "auth.json");
    expect(await Bun.file(auth).exists()).toBe(false);
    await writeFile(auth, JSON.stringify({ anthropic: { type: "api_key", key: "fixture-key" } }));
    await writeFile(join(profile.activeDirectory, "SYSTEM.md"), "Managed profile instructions.");
    const cwd = await createChatWorkspaces(root).create();
    const result = await startPiSession({
      sessionManager: SessionManager.inMemory(cwd),
      chat: true,
      askProjectTrust: async () => true,
      bindings: {
        onError: ({ error }) => {
          throw error;
        },
      },
    });
    if (!result) throw new Error("Chat startup was canceled");
    try {
      expect(result.session.systemPrompt).toContain("Managed profile instructions.");
      expect(result.session.systemPrompt).not.toContain("general-purpose assistant");
    } finally {
      result.session.dispose();
    }
  } finally {
    profile.release();
  }
});

it("rejects missing and relative chosen directories without falling back", async () => {
  const { root } = await fixture();
  await expect(validateProfileChoice({ kind: "directory", path: "relative" })).rejects.toThrow(
    "absolute",
  );
  await expect(
    validateProfileChoice({ kind: "directory", path: join(root, "missing") }),
  ).rejects.toThrow("Cannot access");
  const existing = join(root, "existing");
  await mkdir(existing);
  await expect(
    validateProfileChoice({ kind: "directory", path: existing }),
  ).resolves.toBeUndefined();
});
