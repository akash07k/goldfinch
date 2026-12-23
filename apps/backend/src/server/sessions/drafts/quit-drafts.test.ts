import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { join } from "node:path";
import { createConversation } from "../../../pi/conversation/conversation";
import { cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { inspectQuitDrafts } from "./quit-drafts";

afterEach(cleanupFixtures);

it("reports retained history conflicts but allows never-sent sessions", async () => {
  const { root, cwd } = await fixture(false);
  const sessionFile = join(root, "history.jsonl");
  let conflict = false;
  const conversation = {
    ...createConversation(
      () => {},
      () => {},
    ),
    retainedHistory: () => [{ cwd, sessionFile, hasMessages: conflict }],
    retainedConflicts: () =>
      conflict
        ? [{ path: sessionFile, kind: "external-change" as const, message: "History unavailable" }]
        : [],
  };
  await expect(inspectQuitDrafts(conversation)).resolves.toBeUndefined();
  conflict = true;
  await rejects(inspectQuitDrafts(conversation), /History unavailable/);
  conflict = false;
  await expect(inspectQuitDrafts(conversation)).resolves.toBeUndefined();
});

it("does not bypass unfinished editor operations", async () => {
  const conversation = {
    ...createConversation(
      () => {},
      () => {},
    ),
    assertEditorUpdatesSettled: () => {
      throw new Error("Editor updates remain pending");
    },
  };
  await rejects(inspectQuitDrafts(conversation), /Editor updates remain pending/);
});
