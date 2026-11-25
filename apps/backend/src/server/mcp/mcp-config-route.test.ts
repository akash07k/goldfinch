import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultSettings, validateMcpConfigState, type NotificationDraft } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";
import { mcpConfigRoute } from "./mcp-config-route";

afterEach(cleanupFixtures);

it("exposes the configuration route through the application API", async () => {
  const { root } = await fixture(false);
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => ({ remote: true }),
    () => {},
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  try {
    const response = await handler.app.request("/api/settings/mcp-config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "load", target: { scope: "global" } }),
    });
    expect(response.status).toBe(200);
    expect(validateMcpConfigState(await response.json()).project).toBeNull();
  } finally {
    await handler.close();
  }
});

it("loads and saves personal configuration without opening a Pi session", async () => {
  const { agentDir } = await fixture(false);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const notifications: NotificationDraft[] = [];
  const app = mcpConfigRoute(
    conversation,
    () => agentDir,
    undefined,
    (entry) => notifications.push(entry),
  );
  const post = (body: unknown) =>
    app.request("/mcp-config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const target = { scope: "global" };
  try {
    const response = await post({ action: "load", target });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const state = validateMcpConfigState(await response.json());
    const save = {
      action: "save",
      target,
      revisions: state.revisions,
      projectTrusted: state.projectTrusted,
      changes: [{ action: "set", server: "local", path: [], value: { command: "run" } }],
    };
    expect((await post(save)).status).toBe(200);
    expect(JSON.parse(await readFile(join(agentDir, "mcp.json"), "utf8"))).toEqual({
      mcpServers: { local: { command: "run" } },
    });
    expect((await post(save)).status).toBe(409);
    expect(notifications.map(({ kind }) => kind)).toEqual(["success", "error"]);
    expect(JSON.stringify(notifications)).not.toContain("run");
    expect(conversation.snapshot().session).toBeNull();
  } finally {
    await conversation.close();
  }
});

it("uses the selected session's explicit trust and rejects a changing selection", async () => {
  const { cwd, agentDir, manager } = await fixture();
  const conversation = createConversation(
    (event) => {
      if (event.type !== "conversation-state") return;
      const request = event.session?.inputs[0];
      if (request?.method === "project-trust")
        conversation.respond({
          sessionId: request.sessionId,
          id: request.id,
          value: "trust-session",
        });
    },
    () => {},
  );
  const id = manager.getSessionId();
  let allowedChecks = Infinity;
  const app = mcpConfigRoute(
    conversation,
    () => agentDir,
    () => (--allowedChecks >= 0 ? id : null),
  );
  const post = (body: unknown) =>
    app.request("/mcp-config", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": "client" },
      body: JSON.stringify(body),
    });
  const target = { scope: "project", project: { kind: "selected", sessionId: id } };
  try {
    expect(await conversation.open(manager)).toBe(true);
    const state = validateMcpConfigState(await (await post({ action: "load", target })).json());
    expect(state.projectTrusted).toBe(true);
    const save = {
      action: "save",
      target,
      revisions: state.revisions,
      projectTrusted: state.projectTrusted,
      changes: [{ action: "set", server: "local", path: [], value: { command: "run" } }],
    };
    allowedChecks = 4;
    expect((await post(save)).status).toBe(409);
    expect(await Bun.file(join(cwd, ".pi", "mcp.json")).exists()).toBe(false);
    allowedChecks = Infinity;
    expect((await post(save)).status).toBe(200);
    expect(JSON.parse(await readFile(join(cwd, ".pi", "mcp.json"), "utf8"))).toEqual({
      mcpServers: { local: { command: "run" } },
    });
    expect(manager.getEntries().some((entry) => entry.type === "message")).toBe(false);
  } finally {
    await conversation.close();
  }
});

it("rejects malformed requests and preserves invalid configuration files", async () => {
  const { agentDir } = await fixture(false);
  const file = join(agentDir, "mcp.json");
  await writeFile(file, "{invalid");
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = mcpConfigRoute(conversation, () => agentDir);
  const post = (body: unknown) =>
    app.request("/mcp-config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect((await post({ action: "load", target: { scope: "project" } })).status).toBe(400);
    expect((await post({ action: "load", target: { scope: "global" } })).status).toBe(409);
    expect(await readFile(file, "utf8")).toBe("{invalid");
  } finally {
    await conversation.close();
  }
});
