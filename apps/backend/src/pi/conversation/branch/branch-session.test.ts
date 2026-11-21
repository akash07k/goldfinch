import { afterEach, expect, it } from "bun:test";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { branchSession } from "./branch-session";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("copies the requested branch without changing the source manager", async () => {
  const { root, cwd } = await fixture();
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const first = source.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const second = source.appendMessage({
    role: "user",
    content: [{ type: "text", text: "Restore me" }],
    timestamp: 2,
  });
  source.appendLabelChange(first, "milestone");
  const sourceId = source.getSessionId();
  const sourceFile = source.getSessionFile();
  const sourceEntries = structuredClone(source.getEntries());
  const sourceLeaf = source.getLeafId();

  const fork = branchSession(source, second, "before");
  expect(fork.selectedText).toBe("Restore me");
  expect(fork.manager.getSessionId()).not.toBe(sourceId);
  expect(fork.manager.getBranch().some((entry) => entry.id === second)).toBe(false);
  expect(fork.manager.getLabel(first)).toBe("milestone");
  const clone = branchSession(source, sourceLeaf!, "at");
  expect(clone.manager.getBranch().some((entry) => entry.id === second)).toBe(true);
  expect(clone.manager.getLabel(first)).toBe("milestone");
  expect(source.getSessionId()).toBe(sourceId);
  expect(source.getSessionFile()).toBe(sourceFile);
  expect(source.getEntries()).toEqual(sourceEntries);
  expect(source.getLeafId()).toBe(sourceLeaf);
});

it("forks before the first user message and rejects invalid targets", async () => {
  const { root, cwd } = await fixture();
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const first = source.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const setting = source.appendThinkingLevelChange("high");
  const fork = branchSession(source, first, "before");
  expect(fork.selectedText).toBe("First");
  expect(fork.manager.getEntries()).toEqual([]);
  expect(fork.manager.getHeader()?.parentSession).toBe(source.getSessionFile());
  expect(() => branchSession(source, setting, "before")).toThrow("Select a user message");
  expect(() => branchSession(source, "missing", "at")).toThrow("no longer exists");
  expect(source.getLeafId()).toBe(setting);
});

it("does not offer an image-only user message as a Pi fork target", async () => {
  const { root, cwd } = await fixture();
  const source = SessionManager.create(cwd, join(root, "sessions"));
  const image = source.appendMessage({
    role: "user",
    content: [{ type: "image", data: "fixture", mimeType: "image/png" }],
    timestamp: 1,
  });
  expect(() => branchSession(source, image, "before")).toThrow("with text");
});
