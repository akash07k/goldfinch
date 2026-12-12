import { afterEach, expect, it } from "bun:test";
import { dirname, join, parse } from "node:path";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { validateSessionTrust } from "contracts";
import { conversationRoutes } from "../../../server/conversation/conversation-routes";
import { createConversation } from "../conversation";
import { cleanupFixtures, fixture, windowsShortPath } from "../../test-fixture";

afterEach(cleanupFixtures);

for (const [choice, trusted, saved] of [
  ["trust-session", true, null],
  ["deny-session", false, null],
  ["trust-parent", true, true],
] as const) {
  it(`applies ${choice} through the startup request`, async () => {
    const { cwd, agentDir, marker, manager } = await fixture();
    const errors: Error[] = [];
    const conversation = createConversation(
      (event) => {
        if (event.type !== "conversation-state") return;
        const request = event.session?.inputs[0];
        if (request?.method !== "project-trust") return;
        expect(request.parent).toBe(dirname(cwd));
        conversation.respond({ sessionId: request.sessionId, id: request.id, value: choice });
      },
      (error) => errors.push(error),
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      expect(conversation.trust(manager.getSessionId()).activeTrusted).toBe(trusted);
      expect(await Bun.file(marker).exists()).toBe(trusted);
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBe(saved);
      expect(errors).toEqual([]);
    } finally {
      await conversation.close();
    }
  });
}

for (const [setting, trusted] of [
  ["always", true],
  ["never", false],
] as const) {
  it(`applies the ${setting} global trust default during startup`, async () => {
    const { cwd, agentDir, marker, manager } = await fixture();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProjectTrust: setting }),
    );
    let prompted = false;
    const conversation = createConversation(
      (event) => {
        if (event.type === "conversation-state" && event.session?.inputs.length) prompted = true;
      },
      () => {},
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      expect(prompted).toBe(false);
      expect(conversation.trust(manager.getSessionId()).activeTrusted).toBe(trusted);
      expect(await Bun.file(marker).exists()).toBe(trusted);
      expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
    } finally {
      await conversation.close();
    }
  });
}

it("reports inherited and active trust, and persists changes for the current directory", async () => {
  const { cwd, agentDir, manager } = await fixture();
  const store = new ProjectTrustStore(agentDir);
  const parent = dirname(cwd);
  store.set(parent, false);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const routes = conversationRoutes(conversation, () => {});
  const post = (path: string, value: unknown) =>
    routes.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  const sessionId = manager.getSessionId();
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect((await post("/trust", { sessionId: "other" })).status).toBe(409);
    expect((await post("/trust/save", { sessionId, trusted: "true" })).status).toBe(400);
    expect((await post("/trust/save", { sessionId: "other", trusted: true })).status).toBe(409);
    const before = validateSessionTrust(await (await post("/trust", { sessionId })).json());
    expect(before).toEqual({
      sessionId,
      cwd,
      activeTrusted: false,
      saved: { path: parent, trusted: false },
    });
    expect((await post("/trust/save", { sessionId, trusted: true })).status).toBe(200);
    const after = validateSessionTrust(await (await post("/trust", { sessionId })).json());
    expect(after).toEqual({
      sessionId,
      cwd,
      activeTrusted: false,
      saved: { path: cwd, trusted: true },
    });
    expect(store.get(parent)).toBe(false);
    await conversation.close();
    const reopened = createConversation(
      () => {},
      () => {},
    );
    try {
      expect(await reopened.open(manager)).toBe(true);
      expect(reopened.trust(sessionId).activeTrusted).toBe(true);
    } finally {
      await reopened.close();
    }
  } finally {
    await conversation.close();
  }
});

it.skipIf(process.platform !== "win32")(
  "reads and saves conversation trust through a Windows short path",
  async () => {
    const { cwd, agentDir } = await fixture(true, process.env.PUBLIC ?? parse(tmpdir()).root);
    const short = windowsShortPath(cwd);
    const manager = SessionManager.inMemory(short);
    const store = new ProjectTrustStore(agentDir);
    store.set(cwd, true);
    const conversation = createConversation(
      () => {},
      () => {},
    );
    const routes = conversationRoutes(conversation, () => {});
    const sessionId = manager.getSessionId();
    try {
      expect(await conversation.open(manager)).toBe(true);
      expect(conversation.trust(sessionId).saved).toEqual({ path: cwd, trusted: true });
      const response = await routes.request("/trust/save", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, trusted: false }),
      });
      expect(response.status).toBe(200);
      expect(conversation.trust(sessionId).saved).toEqual({ path: cwd, trusted: false });
      expect(store.get(cwd)).toBe(false);
    } finally {
      await conversation.close();
    }
  },
);

it("reports a damaged trust store without overwriting it", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    const path = join(agentDir, "trust.json");
    await writeFile(path, "invalid");
    const routes = conversationRoutes(conversation, () => {});
    const response = await routes.request("/trust/save", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: manager.getSessionId(), trusted: false }),
    });
    expect(response.status).toBe(409);
    expect(await Bun.file(path).text()).toBe("invalid");
  } finally {
    await conversation.close();
  }
});
