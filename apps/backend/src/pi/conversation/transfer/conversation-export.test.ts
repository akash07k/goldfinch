import { afterEach, expect, it } from "bun:test";
import { readFile, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import { sameExportLocation } from "./conversation-export";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("exports only the selected branch and requires confirmation to overwrite", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const first = manager.appendMessage({ role: "user", content: "shared", timestamp: Date.now() });
  manager.appendMessage({ role: "user", content: "abandoned", timestamp: Date.now() });
  manager.branch(first);
  manager.appendMessage({ role: "user", content: "selected", timestamp: Date.now() });
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const routes = conversationRoutes(conversation, () => {});
  const request = (
    path: string,
    format: "html" | "jsonl",
    overwrite = false,
    sessionId = manager.getSessionId(),
  ) =>
    routes.request("/export", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId, path, format, overwrite }),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    const jsonl = join(root, "branch.jsonl");
    const html = join(root, "branch.html");
    expect((await request(jsonl, "jsonl")).status).toBe(200);
    const exported = await readFile(jsonl, "utf8");
    expect(exported).toContain("shared");
    expect(exported).toContain("selected");
    expect(exported).not.toContain("abandoned");
    expect((await request(html, "html")).status).toBe(200);
    const contents = await readFile(html, "utf8");
    const encoded = contents.match(
      /<script id="session-data" type="application\/json">([^<]+)<\/script>/,
    )?.[1];
    expect(encoded).toBeDefined();
    const embedded = Buffer.from(encoded!, "base64").toString("utf8");
    expect(embedded).toContain("selected");
    expect(embedded).not.toContain("abandoned");
    await writeFile(jsonl, "original");
    const conflict = await request(jsonl, "jsonl");
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: { code: "export-exists" } });
    expect(await readFile(jsonl, "utf8")).toBe("original");
    expect((await request(jsonl, "jsonl", true)).status).toBe(200);
    expect(await readFile(jsonl, "utf8")).toContain("selected");
    const sessionFile = manager.getSessionFile()!;
    const originalSession = await readFile(sessionFile, "utf8");
    const alias = join(root, "sessions-alias");
    await symlink(dirname(sessionFile), alias, process.platform === "win32" ? "junction" : "dir");
    expect(
      sameExportLocation(join(dirname(sessionFile), "new.jsonl"), join(alias, "new.jsonl")),
    ).toBe(true);
    expect((await request(sessionFile, "jsonl", true)).status).toBe(409);
    expect((await request(join(alias, basename(sessionFile)), "jsonl", true)).status).toBe(409);
    expect(await readFile(sessionFile, "utf8")).toBe(originalSession);
    expect((await request(html, "html", false, "other")).status).toBe(409);
    expect((await request(join(root, "invalid.txt"), "jsonl")).status).toBe(409);
  } finally {
    await conversation.close();
  }
});
