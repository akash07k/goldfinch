import { afterEach, expect, it } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  defaultSettings,
  validatePackageInspection,
  validatePackageOperation,
  type NotificationDraft,
} from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { createPackageContext } from "../../pi/packages/package-context";
import { createPackageService } from "../../pi/packages/package-service";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createFoundationHandler } from "../foundation";
import { packageRoute } from "./package-route";

afterEach(cleanupFixtures);

it("exposes inspection through the application API without starting a session", async () => {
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
    const response = await handler.app.request("/api/settings/packages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "inspect", target: { scope: "global" } }),
    });
    expect(response.status).toBe(200);
    expect(validatePackageInspection(await response.json()).packages).toEqual([]);
    expect(handler.conversation.snapshot().session).toBeNull();
  } finally {
    await handler.close();
  }
});

it("shares operation state and rejects overlapping operations across clients", async () => {
  const { agentDir, cwd } = await fixture(false);
  const path = join(cwd, "package");
  await mkdir(path);
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => (started = resolve));
  const blocker = new Promise<void>((resolve) => (release = resolve));
  const open: typeof createPackageContext = async (...args) => {
    const context = await createPackageContext(...args);
    context.manager.install = async () => {
      started();
      await blocker;
    };
    return context;
  };
  const entries: NotificationDraft[] = [];
  const service = createPackageService(agentDir, (entry) => entries.push(entry), open);
  const conversation = createConversation(
    () => {},
    () => {},
  );
  const app = packageRoute(service, conversation);
  const post = (body: unknown, client = "one") =>
    app.request("/packages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": client },
      body: JSON.stringify(body),
    });

  const target = { scope: "global", project: { kind: "folder", cwd } };
  try {
    expect((await post({ action: "bad", target })).status).toBe(400);
    const inspection = validatePackageInspection(
      await (await post({ action: "inspect", target })).json(),
    );
    const action = { action: "install", target, revision: inspection.revision, source: path };
    const response = await post(action);
    expect(response.status).toBe(202);
    const startedOperation = validatePackageOperation(await response.json());
    await entered;
    expect((await post(action, "two")).status).toBe(409);
    const polling = await app.request("/package-operation", {
      headers: { "x-goldfinch-controller": "two" },
    });
    expect(polling.headers.get("cache-control")).toBe("no-store");
    const snapshot = (await polling.json()) as { operation: unknown };
    expect(validatePackageOperation(snapshot.operation).id).toBe(startedOperation.id);
    release();
    await service.close();
    expect(service.snapshot()?.status).toBe("complete");
    expect(entries).toMatchObject([{ kind: "completion" }]);
  } finally {
    release();
    await service.close();
    await conversation.close();
  }
});

it("uses selected-session trust, rejects another client and saves after a mid-install switch", async () => {
  const { agentDir, cwd, manager } = await fixture();
  const path = join(cwd, "package");
  await mkdir(path);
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
  let viewed = id;
  const open: typeof createPackageContext = async (...args) => {
    const context = await createPackageContext(...args);
    const install = context.manager.install.bind(context.manager);
    context.manager.install = async (...rest) => {
      await install(...rest);
      viewed = "another";
    };
    return context;
  };
  const service = createPackageService(agentDir, () => {}, open);
  const app = packageRoute(service, conversation, (controller) =>
    controller === "one" ? viewed : null,
  );
  const target = { scope: "project", project: { kind: "selected", sessionId: id } };
  const post = (body: unknown, controller: string) =>
    app.request("/packages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": controller },
      body: JSON.stringify(body),
    });
  try {
    expect(await conversation.open(manager)).toBe(true);
    expect((await post({ action: "inspect", target }, "two")).status).toBe(409);
    const state = validatePackageInspection(
      await (await post({ action: "inspect", target }, "one")).json(),
    );
    expect(state.projectTrusted).toBe(true);
    const response = await post(
      { action: "install", target, revision: state.revision, source: path },
      "one",
    );
    expect(response.status).toBe(202);
    await service.close();
    expect(service.snapshot()?.status).toBe("complete");
    expect(
      JSON.parse(await readFile(join(cwd, ".pi", "settings.json"), "utf8")).packages,
    ).toHaveLength(1);
    expect(manager.getEntries().some((entry) => entry.type === "message")).toBe(false);
  } finally {
    await service.close();
    await conversation.close();
  }
});
