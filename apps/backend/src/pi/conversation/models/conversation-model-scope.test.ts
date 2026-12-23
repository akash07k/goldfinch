import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("changes the selected session scope and persists only when requested", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const settingsPath = join(agentDir, "settings.json");
  const settings = { enabledModels: ["anthropic/claude-sonnet-4-6"] };
  await writeFile(settingsPath, JSON.stringify(settings));
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const third = SessionManager.create(cwd, join(root, "third"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  const request = (body: unknown) =>
    app.request("/models/scope", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const opus = { provider: "anthropic", id: "claude-opus-4-6" };
  try {
    expect(await conversation.open(first)).toBe(true);
    const id = first.getSessionId();
    expect(await conversation.open(second)).toBe(true);
    expect(await conversation.open(first)).toBe(true);
    expect((await request({ sessionId: id, models: [opus], persist: false })).status).toBe(200);
    expect((await conversation.catalog(id)).scoped).toMatchObject([opus]);
    expect(JSON.parse(await readFile(settingsPath, "utf8"))).toEqual(settings);
    expect((await request({ sessionId: id, models: [opus, opus], persist: false })).status).toBe(
      409,
    );
    // Saving the scope must not pull other file changes into the running session.
    await writeFile(settingsPath, JSON.stringify({ ...settings, hideThinkingBlock: true }));
    const hidden = conversation.snapshot().session?.hideThinkingBlock;
    expect((await request({ sessionId: id, models: [opus], persist: true })).status).toBe(200);
    expect(conversation.snapshot().session?.hideThinkingBlock).toBe(hidden);
    await writeFile(settingsPath, JSON.stringify(settings));
    expect(
      (await request({ sessionId: id, models: [{ ...opus, id: "missing" }], persist: false }))
        .status,
    ).toBe(409);
    expect((await request({ sessionId: id, models: [], persist: false })).status).toBe(400);
    expect((await conversation.catalog(id)).scoped).toMatchObject([opus]);
    expect((await request({ sessionId: id, models: [opus], persist: true })).status).toBe(200);
    expect(JSON.parse(await readFile(settingsPath, "utf8")).enabledModels).toEqual([
      "anthropic/claude-opus-4-6",
    ]);
    expect(await conversation.open(second)).toBe(true);
    expect((await conversation.catalog(second.getSessionId())).scoped[0]?.id).toBe(
      "claude-sonnet-4-6",
    );
    expect(await conversation.open(third)).toBe(true);
    expect((await conversation.catalog(third.getSessionId())).scoped).toMatchObject([opus]);
    const all = (await conversation.catalog(third.getSessionId())).all.map(({ provider, id }) => ({
      provider,
      id,
    }));
    expect(
      (await request({ sessionId: third.getSessionId(), models: all, persist: true })).status,
    ).toBe(200);
    expect((await conversation.catalog(third.getSessionId())).scoped).toEqual([]);
    expect(JSON.parse(await readFile(settingsPath, "utf8")).enabledModels).toBeUndefined();
    expect((await request({ sessionId: id, models: [opus], persist: false })).status).toBe(200);
    expect((await conversation.catalog(id)).scoped).toMatchObject([opus]);
    expect((await conversation.catalog(third.getSessionId())).scoped).toEqual([]);
    expect(JSON.parse(await readFile(settingsPath, "utf8")).enabledModels).toBeUndefined();

    await writeFile(settingsPath, "{ invalid");
    expect((await request({ sessionId: id, models: [opus], persist: true })).status).toBe(409);
    expect(await readFile(settingsPath, "utf8")).toBe("{ invalid");
    await writeFile(settingsPath, "{}");
    expect((await request({ sessionId: id, models: [opus], persist: true })).status).toBe(200);
    expect(JSON.parse(await readFile(settingsPath, "utf8")).enabledModels).toEqual([
      "anthropic/claude-opus-4-6",
    ]);
  } finally {
    await conversation.close();
  }
});

it("preserves thinking levels when saving retained scoped models", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const settingsPath = join(agentDir, "settings.json");
  await writeFile(
    settingsPath,
    JSON.stringify({
      defaultProvider: "anthropic",
      defaultModel: "claude-sonnet-4-6",
      enabledModels: ["anthropic/claude-sonnet-4-6:high"],
    }),
  );
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = conversationRoutes(conversation, () => {});
  try {
    expect(await conversation.open(first)).toBe(true);
    const response = await app.request("/models/scope", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: first.getSessionId(),
        models: [
          { provider: "anthropic", id: "claude-sonnet-4-6" },
          { provider: "anthropic", id: "claude-opus-4-6" },
        ],
        persist: true,
      }),
    });
    expect(response.status).toBe(200);
    expect(JSON.parse(await readFile(settingsPath, "utf8")).enabledModels).toEqual([
      "anthropic/claude-sonnet-4-6:high",
      "anthropic/claude-opus-4-6",
    ]);
    expect(await conversation.open(second)).toBe(true);
    expect(conversation.snapshot().session?.thinkingLevel).toBe("high");
  } finally {
    await conversation.close();
  }
});
