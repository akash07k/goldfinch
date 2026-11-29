import { afterEach, expect, it } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateConversationEvent, validateSelectionResponse } from "contracts";
import {
  loadConversationSelection,
  openConversation,
} from "../../../../web/src/conversation/conversation";
import { setRemoteController, setRemoteMode } from "../../../../web/src/platform/http";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createController } from "../connection/controller";
import { createRemoteApi } from "../connection/remote-api";
import { createFoundationHandler } from "../foundation";

afterEach(async () => {
  setRemoteMode(false);
  await cleanupFixtures();
});

it("routes frontend client requests to each remote controller's selected session", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "sessions"));
  first.appendMessage({ role: "user", content: "First", timestamp: 1 });
  const second = SessionManager.create(cwd, join(root, "sessions"));
  second.appendMessage({ role: "user", content: "Second", timestamp: 2 });
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const controller = createController((id) => handler.forgetRemoteView(id));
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
    undefined,
    undefined,
    undefined,
    undefined,
    (id) => controller.owns(id, performance.now()),
  );
  const app = createRemoteApi(handler.app, controller);
  const guardedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request, init?: RequestInit) =>
      typeof input === "string" && input.startsWith("/api/")
        ? app.request(input, init)
        : guardedFetch(input, init),
    { preconnect: guardedFetch.preconnect },
  );
  try {
    const firstLease = (await (
      await app.request("/api/controller", { method: "POST" })
    ).json()) as {
      id: string;
    };
    const secondLease = (await (
      await app.request("/api/controller", { method: "POST" })
    ).json()) as {
      id: string;
    };
    const firstEvents = (
      await app.request(`/api/events?controller=${firstLease.id}`)
    ).body!.getReader();
    const secondEvents = (
      await app.request(`/api/events?controller=${secondLease.id}`)
    ).body!.getReader();
    setRemoteMode(true);
    setRemoteController(firstLease.id);
    expect(await openConversation({ cwd, sessionFile: first.getSessionFile()! })).toEqual({
      sessionId: first.getSessionId(),
    });
    setRemoteController(secondLease.id);
    expect(await openConversation({ cwd, sessionFile: second.getSessionFile()! })).toEqual({
      sessionId: second.getSessionId(),
    });
    expect((await loadConversationSelection())?.sessionFile).toBe(second.getSessionFile());
    setRemoteController(firstLease.id);
    expect((await loadConversationSelection())?.sessionFile).toBe(first.getSessionFile());
    await firstEvents.cancel();
    await secondEvents.cancel();
  } finally {
    await handler.close();
  }
}, 10_000);

it("keeps the Local desktop selection when a remote frontend opens another conversation", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const local = SessionManager.create(cwd, join(root, "sessions"));
  local.appendMessage({ role: "user", content: "Local", timestamp: 1 });
  const remote = SessionManager.create(cwd, join(root, "sessions"));
  remote.appendMessage({ role: "user", content: "Remote", timestamp: 2 });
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
    undefined,
    undefined,
    undefined,
    undefined,
    () => true,
  );
  const open = (manager: SessionManager, controller?: string) =>
    handler.app.request("/api/conversation/open", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(controller && { "x-goldfinch-controller": controller }),
      },
      body: JSON.stringify({ cwd, sessionFile: manager.getSessionFile() }),
    });
  const reader = (await handler.app.request("/api/events")).body!.getReader();
  const nextState = async () => {
    while (true) {
      const event = await reader.read();
      if (event.done) throw new Error("Local event stream ended");
      const text = new TextDecoder().decode(event.value);
      if (!text.includes("event: conversation-state\n")) continue;
      const data = text.split("\n").find((line) => line.startsWith("data: "));
      if (!data) throw new Error("Missing conversation state");
      const state = validateConversationEvent(JSON.parse(data.slice(6)));
      if (state.type !== "conversation-state") throw new Error("Invalid conversation state");
      return state;
    }
  };
  try {
    expect((await open(remote, "remote")).status).toBe(202);
    const empty = await handler.app.request("/api/conversation/selection");
    expect(validateSelectionResponse(await empty.json()).selection).toBeNull();
    expect((await open(local)).status).toBe(202);
    while (true) {
      const state = await nextState();
      if (state.session?.sessionId === local.getSessionId() && state.session.status === "ready")
        break;
    }
    expect((await open(remote, "remote")).status).toBe(202);
    const response = await handler.app.request("/api/conversation/selection");
    expect(response.status).toBe(200);
    expect(validateSelectionResponse(await response.json()).selection?.sessionFile).toBe(
      local.getSessionFile(),
    );
    while (true) {
      const state = await nextState();
      expect(state.session?.sessionId).toBe(local.getSessionId());
      if (
        state.background?.some(
          (entry) => entry.sessionId === remote.getSessionId() && entry.status === "ready",
        )
      )
        break;
    }
    const prompt = (manager: SessionManager, controller?: string) =>
      handler.app.request("/api/settings/system-prompt", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(controller && { "x-goldfinch-controller": controller }),
        },
        body: JSON.stringify({
          scope: "project",
          file: "append",
          action: "load",
          sessionId: manager.getSessionId(),
        }),
      });
    expect((await prompt(local)).status).toBe(200);
    expect((await prompt(remote, "remote")).status).toBe(200);
    expect((await prompt(remote)).status).toBe(409);
    const effective = (manager: SessionManager, controller?: string) =>
      handler.app.request("/api/settings/effective-system-prompt", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(controller && { "x-goldfinch-controller": controller }),
        },
        body: JSON.stringify({ sessionId: manager.getSessionId() }),
      });
    expect((await effective(local)).status).toBe(200);
    expect((await effective(remote, "remote")).status).toBe(200);
    expect((await effective(remote)).status).toBe(409);
    const defaults = (manager: SessionManager, controller?: string) =>
      handler.app.request("/api/settings/provider-defaults", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(controller && { "x-goldfinch-controller": controller }),
        },
        body: JSON.stringify({
          action: "load",
          target: {
            scope: "project",
            project: { kind: "selected", sessionId: manager.getSessionId() },
          },
        }),
      });
    expect((await defaults(local)).status).toBe(200);
    expect((await defaults(remote, "remote")).status).toBe(200);
    expect((await defaults(remote)).status).toBe(409);
  } finally {
    await reader.cancel();
    await handler.close();
  }
}, 10_000);
