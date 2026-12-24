import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { conversationRoutes } from "../../../../server/conversation/conversation-routes";
import { createConversation } from "../../conversation";
import { cleanupFixtures, fixture } from "../../../test-fixture";

afterEach(cleanupFixtures);

it("runs shell submissions in the owning directory and persists their context choices", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const sent: string[] = [];
  const conversation = createConversation(
    (event) => {
      if (event.type === "conversation-feedback") sent.push(event.kind);
    },
    () => {},
  );
  const id = manager.getSessionId();
  try {
    expect(await conversation.open(manager)).toBe(true);
    let accepted = false;
    await conversation.prompt(id, "! pwd", () => {
      accepted = true;
    });

    expect(accepted).toBe(true);
    await conversation.prompt(id, "!! echo private");
    expect(sent.filter((kind) => kind === "submission")).toHaveLength(2);
    const messages = manager
      .getEntries()
      .flatMap((entry) =>
        entry.type === "message" && entry.message.role === "bashExecution" ? [entry.message] : [],
      );
    expect(messages).toHaveLength(2);
    expect(messages[0]?.output.replaceAll("\\", "/").toLowerCase()).toContain(
      cwd
        .replaceAll("\\", "/")
        .toLowerCase()
        .replace(/^([a-z]):/, "/$1"),
    );
    expect(messages[0]?.excludeFromContext).toBe(false);
    expect(messages[1]).toMatchObject({ command: "echo private", excludeFromContext: true });
    const reopened = SessionManager.open(manager.getSessionFile()!, undefined, cwd);
    expect(reopened.getEntries()).toEqual(manager.getEntries());
    await rejects(conversation.prompt(id, "! exit 3"), /exit code 3/i);
    expect(() => conversation.prompt(id, "!")).toThrow(/enter a shell command/i);
    expect(() =>
      conversation.prompt(id, "! echo no", undefined, "steer", [{ type: "file", path: "test" }]),
    ).toThrow(/cannot receive attachments/i);
    expect(() => conversation.prompt("other", "! echo nope")).toThrow(/no longer open/i);
  } finally {
    await conversation.close();
  }
});

it("reports shell execution failures through the prompt boundary", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  const request = (text: string) =>
    app.request("/prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId(), text }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    const success = await request("! echo hello");
    expect(success.status).toBe(202);
    const failure = await request("! exit 4");
    expect(failure.status).toBe(409);
    expect(await failure.json()).toMatchObject({
      error: { code: "prompt-rejected", message: expect.stringMatching(/exit code 4/i) },
    });
    expect(
      conversation
        .snapshot()
        .session?.entries.some(
          ({ entry }) =>
            entry &&
            typeof entry === "object" &&
            "message" in entry &&
            entry.message &&
            typeof entry.message === "object" &&
            "exitCode" in entry.message &&
            entry.message.exitCode === 4,
        ),
    ).toBe(true);
  } finally {
    await conversation.close();
  }
});
