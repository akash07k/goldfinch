import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { validateSystemPromptResult } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { systemPromptRoute } from "./system-prompt-route";

afterEach(cleanupFixtures);

it("edits global and selected project prompts without changing trust", async () => {
  const { agentDir, cwd, manager } = await fixture();
  const trust = new ProjectTrustStore(agentDir);
  trust.set(cwd, false);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = systemPromptRoute(conversation, () => agentDir);
  const request = (body: unknown) =>
    app.request("http://127.0.0.1/system-prompt", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const global = { scope: "global", file: "replacement" };
  const project = { scope: "project", file: "append", sessionId: manager.getSessionId() };
  try {
    const initial = await request({ ...global, action: "load" });
    expect(initial.headers.get("cache-control")).toBe("no-store");
    const globalFile = validateSystemPromptResult(await initial.json());
    expect(globalFile.content).toBeNull();
    expect(
      (await request({ ...global, action: "save", revision: globalFile.revision, content: "" }))
        .status,
    ).toBe(200);
    expect(await readFile(join(agentDir, "SYSTEM.md"), "utf8")).toBe("");
    expect((await request({ ...project, action: "load" })).status).toBe(409);

    expect(await conversation.open(manager)).toBe(true);
    const loaded = validateSystemPromptResult(
      await (await request({ ...project, action: "load" })).json(),
    );
    expect(loaded.activeTrusted).toBe(false);
    expect(loaded.path).toBe(join(cwd, ".pi", "APPEND_SYSTEM.md"));
    expect(
      (await request({ ...project, action: "save", revision: loaded.revision, content: "draft" }))
        .status,
    ).toBe(200);
    expect(await readFile(loaded.path, "utf8")).toBe("draft");
    expect(trust.get(cwd)).toBe(false);
    expect(conversation.trust(project.sessionId).activeTrusted).toBe(false);
    expect((await request({ ...project, sessionId: "other", action: "load" })).status).toBe(409);
    expect((await request({ ...project, path: loaded.path, action: "load" })).status).toBe(400);

    const saved = validateSystemPromptResult(
      await (await request({ ...project, action: "load" })).json(),
    );
    await writeFile(saved.path, "external");
    const conflict = await request({
      ...project,
      action: "save",
      revision: saved.revision,
      content: "draft",
    });
    expect(conflict.status).toBe(409);
    expect(await readFile(saved.path, "utf8")).toBe("external");
  } finally {
    await conversation.close();
  }
});
