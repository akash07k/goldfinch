import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateMcpSessionResult, type NotificationDraft } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";
import { mcpSessionRoute } from "./mcp-session-route";

afterEach(cleanupFixtures);

it("routes actions to the requesting frontend's selected session", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(agentDir, "mcp.json"),
    JSON.stringify({ mcpServers: { disabled: { url: "http://127.0.0.1:1", enabled: false } } }),
  );
  const conversation = createConversation(
    () => {},
    () => {},
  );
  let selected: string | null = manager.getSessionId();
  const app = mcpSessionRoute(conversation, (controller) =>
    controller === "first" ? selected : null,
  );
  const post = (body: unknown, controller = "first") =>
    app.request("/mcp-session", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": controller },
      body: JSON.stringify(body),
    });
  const request = { sessionId: manager.getSessionId(), action: "status" };
  try {
    expect(await conversation.open(manager)).toBe(true);
    const response = await post(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(validateMcpSessionResult(await response.json()).notices).toContainEqual({
      level: "info",
      message: expect.stringMatching(/disabled: disabled/),
    });
    expect((await post(request, "second")).status).toBe(409);
    selected = null;
    expect((await post(request)).status).toBe(409);
    expect((await post({ ...request, server: "invalid" })).status).toBe(400);
    expect(manager.getEntries().some((entry) => entry.type === "message")).toBe(false);
  } finally {
    await conversation.close();
  }
});

it("exposes the route through the application API without starting a session", async () => {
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
    const response = await handler.app.request("/api/settings/mcp-session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "unopened", action: "status" }),
    });

    expect(response.status).toBe(409);
    expect(handler.conversation.snapshot().session).toBeNull();
  } finally {
    await handler.close();
  }
});

it("records mutation outcomes once without retaining sign-in notices", async () => {
  const entries: NotificationDraft[] = [];
  const conversation = createConversation(
    () => {},
    () => {},
  );
  spyOn(conversation, "snapshot").mockReturnValue({
    type: "conversation-state",
    session: {
      sessionId: "session",
      cwd: "C:\\project",
      status: "ready",
      idle: true,
      entries: [],
      inputs: [],
      diagnostics: [],
    },
  });
  spyOn(conversation, "mcpAction").mockImplementation(async (_id, action) => {
    if (action === "logout") throw new Error("private failure");
    return {
      sessionId: "session",
      notices: [{ level: "info", message: "https://example.test/secret" }],
      tools: [],
    };
  });
  const app = mcpSessionRoute(conversation, undefined, (entry) => entries.push(entry));
  const post = (action: string) =>
    app.request("/mcp-session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: "session", action }),
    });
  try {
    expect((await post("status")).status).toBe(200);
    expect((await post("login")).status).toBe(200);
    expect((await post("logout")).status).toBe(409);
    expect(entries.map((entry) => entry.kind)).toEqual(["info", "error"]);
    expect(JSON.stringify(entries)).not.toContain("secret");
    expect(JSON.stringify(entries)).not.toContain("private failure");
  } finally {
    await conversation.close();
  }
});
