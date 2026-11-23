import { afterEach, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { validateImportSessionResult } from "contracts";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("prepares an import for the selected session and rejects retained identity conflicts", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const selected = SessionManager.create(cwd, join(root, "selected"));
  selected.appendMessage({ role: "user", content: "original", timestamp: Date.now() });
  const other = SessionManager.create(cwd, join(root, "other"));
  other.appendMessage({ role: "user", content: "imported", timestamp: Date.now() });
  const source = other.getSessionFile()!;
  const original = await readFile(source, "utf8");
  const duplicate = join(root, "duplicate.jsonl");
  await copyFile(selected.getSessionFile()!, duplicate);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const routes = conversationRoutes(conversation, () => {});
  const request = (sessionId: string, path: string) =>
    routes.request("/import/prepare", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, path }),
    });
  try {
    expect(await conversation.open(selected)).toBe(true);
    const conflict = await request(selected.getSessionId(), duplicate);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: { code: "import-failed", message: expect.stringContaining("different identity") },
    });
    expect(existsSync(join(selected.getSessionDir(), "duplicate.jsonl"))).toBe(false);
    expect((await request("wrong-session", source)).status).toBe(409);
    const result = await request(selected.getSessionId(), source);
    expect(result.status).toBe(200);
    const body = validateImportSessionResult(await result.json());
    expect(body).toEqual({
      sessionId: selected.getSessionId(),
      cwd,
      sessionFile: join(selected.getSessionDir(), source.split(/[\\/]/).at(-1)!),
    });
    expect(await readFile(body.sessionFile, "utf8")).toBe(original);
    expect(await readFile(source, "utf8")).toBe(original);
    expect(SessionManager.open(body.sessionFile).getSessionId()).toBe(other.getSessionId());
    expect(conversation.snapshot().session?.sessionId).toBe(selected.getSessionId());
  } finally {
    await conversation.close();
  }
});
