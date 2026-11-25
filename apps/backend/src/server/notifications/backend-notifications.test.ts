import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  defaultSettings,
  validateNotificationHistory,
  validatePendingNotifications,
} from "contracts";
import { cleanupFixtures, fixture, loadFaux } from "../../pi/test-fixture";
import * as piSession from "../../pi/sessions/session";
import { createFoundationHandler } from "../foundation";
import { createNotificationHistory } from "./notification-history";

afterEach(cleanupFixtures);

it("records backend events without connected frontends or enabled feedback", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_start", (_event, ctx) => {
      ctx.ui.notify("Fixture notice", "info");
    });`,
  );
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ provider: "anthropic", api: "anthropic-messages" });
  provider.setResponses([fauxAssistantMessage("Private fixture response")]);
  const original = piSession.startPiSession;
  const spy = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    if (result) result.session.agent.streamFunction = provider.provider.streamSimple;
    return result;
  });

  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  try {
    expect(await handler.conversation.open(manager)).toBe(true);
    await handler.conversation.prompt(manager.getSessionId(), "Private fixture prompt");
    await handler.close();
    const entries = (await createNotificationHistory(root).load()).entries;
    expect(entries.filter((entry) => entry.message === "Fixture notice")).toHaveLength(1);
    expect(entries.filter((entry) => entry.kind === "completion")).toHaveLength(1);
    expect(entries.every((entry) => entry.source === "backend")).toBe(true);
    expect(JSON.stringify(entries)).not.toContain("Private fixture");
    expect(errors).toEqual([]);
  } finally {
    spy.mockRestore();
    await handler.close();
  }
});

it("keeps live pending inputs available after history retention and clearing", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_start", (_event, ctx) => {
      void ctx.ui.input("Fixture question", "Private placeholder");
    });`,
  );
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    () => {},
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const request = (path: string, body?: unknown) =>
    handler.app.request(`http://127.0.0.1:1234/api/notifications${path}`, {
      method: body === undefined ? "GET" : "POST",
      ...(body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  try {
    let stream = (await handler.app.request("http://127.0.0.1:1234/api/events")).body!.getReader();
    const next = async () => {
      const result = await stream.read();
      if (result.done) throw new Error("Event stream ended");
      return new TextDecoder().decode(result.value);
    };
    const pendingChanged = async () => {
      for (let count = 0; count < 30; count++) {
        if ((await next()).includes("event: notification-pending-change")) return;
      }
      throw new Error("Pending-input change was not broadcast");
    };
    await next();
    await next();
    expect(await handler.conversation.open(manager)).toBe(true);
    await pendingChanged();
    const pending = validatePendingNotifications(await (await request("/pending")).json());
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ title: "Fixture question", method: "input", cwd });
    expect(JSON.stringify(pending)).not.toContain("Private placeholder");
    const history = validateNotificationHistory(await (await request("")).json());
    const input = history.entries.find((entry) => entry.kind === "input");
    if (!input) throw new Error("Missing input history entry");
    await stream.cancel();
    for (let index = 0; index < 201; index++) {
      expect(
        (
          await request("", {
            type: "append",
            value: { source: "frontend", kind: "info", message: `Notice ${index}` },
          })
        ).status,
      ).toBe(201);
    }
    const retained = validateNotificationHistory(await (await request("")).json()).entries;
    expect(retained).toHaveLength(200);
    expect(retained.some((entry) => entry.id === input.id)).toBe(false);
    expect(validatePendingNotifications(await (await request("/pending")).json())).toEqual(pending);
    expect((await request("", { type: "remove", value: retained[0]!.id })).status).toBe(200);
    expect(validatePendingNotifications(await (await request("/pending")).json())).toEqual(pending);
    stream = (await handler.app.request("http://127.0.0.1:1234/api/events")).body!.getReader();
    await next();
    await next();
    handler.conversation.respond({
      sessionId: pending[0]!.sessionId,
      id: pending[0]!.id,
      value: null,
    });
    await pendingChanged();
    expect(validatePendingNotifications(await (await request("/pending")).json())).toEqual([]);
    await stream.cancel();
  } finally {
    await handler.close();
  }
});

it("reports backend history write failures to a later connecting frontend", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(join(root, "notifications.json"), "invalid history");
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_start", (_event, ctx) => {
      ctx.ui.notify("Fixture notice", "info");
    });`,
  );
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  try {
    expect(
      await handler.conversation.open(SessionManager.create(cwd, join(root, "sessions"))),
    ).toBe(true);
    const history = await handler.app.request("http://127.0.0.1:1234/api/notifications");
    expect(history.status).toBe(500);
    const status = await handler.app.request("http://127.0.0.1:1234/api/notifications/status");
    expect(await status.json()).toEqual({ writeFailures: 1 });
    expect(errors.length).toBeGreaterThan(0);
  } finally {
    await handler.close();
  }
});

it("reports pending input from a background-only session", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_start", (_event, ctx) => {
      void ctx.ui.input("Background question");
    });`,
  );
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    () => {},
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  try {
    expect(await handler.conversation.open(manager, undefined, { background: true })).toBe(true);
    expect(handler.conversation.snapshot().session).toBeNull();
    const response = await handler.app.request("http://127.0.0.1:1234/api/notifications/pending");
    expect(validatePendingNotifications(await response.json())).toMatchObject([
      { sessionId: manager.getSessionId(), title: "Background question" },
    ]);
    const history = await handler.app.request("http://127.0.0.1:1234/api/notifications");
    const entries = validateNotificationHistory(await history.json()).entries;
    expect(entries).toContainEqual(
      expect.objectContaining({ kind: "input", sessionId: manager.getSessionId() }),
    );
    const input = entries.find((entry) => entry.kind === "input");
    if (!input) throw new Error("Missing input history entry");
    const cleared = await handler.app.request("http://127.0.0.1:1234/api/notifications", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "remove", value: input.id }),
    });
    expect(cleared.status).toBe(200);
    const afterClear = await handler.app.request("http://127.0.0.1:1234/api/notifications/pending");
    expect(validatePendingNotifications(await afterClear.json())).toMatchObject([
      { sessionId: manager.getSessionId(), title: "Background question" },
    ]);
  } finally {
    await handler.close();
  }
});
