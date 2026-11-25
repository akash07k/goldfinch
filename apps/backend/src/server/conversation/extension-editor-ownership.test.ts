import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { defaultSettings } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createController } from "../connection/controller";
import { createRemoteApi } from "../connection/remote-api";
import { createFoundationHandler } from "../foundation";
import { waitFor } from "./conversation-prompt-fixture";

afterEach(cleanupFixtures);

it("routes startup and command editor changes to their frontend and reviews later background work", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.on("session_start", (_event, ctx) => {
        ctx.ui.setEditorText("startup");
        const later = new Promise((resolve) => { globalThis.goldfinchLaterEditor = resolve; });
        void later.then(() => ctx.ui.setEditorText("background"));
      });
      pi.registerCommand("draft", { handler: async (_args, ctx) => {
        await Promise.resolve();
        ctx.ui.setEditorText("command");
      } });
    };`,
  );
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const controller = createController((id) => handler.forgetRemoteView(id));
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => ({ remote: true }),
    (error) => errors.push(error),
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
  const acquire = async () =>
    ((await (await app.request("/api/controller", { method: "POST" })).json()) as { id: string })
      .id;
  const post = (owner: string, route: string, body: unknown) =>
    app.request(`/api/conversation/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": owner },
      body: JSON.stringify(body),
    });
  try {
    const first = await acquire();
    const second = await acquire();
    const opened = await post(first, "open", { cwd });
    expect(opened.status).toBe(202);
    const { sessionId } = (await opened.json()) as { sessionId: string };
    const nextAction = (text: string) =>
      waitFor(() => {
        const session = handler.conversation.snapshot(sessionId).session;
        const action = session?.editorActions?.[0];
        return session?.status === "ready" && action?.text === text ? action : undefined;
      });
    const claim = async (owner: string, id: string, review = false) =>
      (await (await post(owner, "editor/claim", { sessionId, id, review })).json()) as {
        status: string;
      };
    const acknowledge = (owner: string, id: string) =>
      post(owner, "editor/acknowledge", { sessionId, id });
    const startup = await nextAction("startup");
    expect(await claim(second, startup.id)).toEqual({ status: "other" });
    expect(await claim(first, startup.id)).toEqual({ status: "claimed" });
    expect((await acknowledge(second, startup.id)).status).toBe(409);
    expect((await acknowledge(first, startup.id)).status).toBe(200);
    expect((await post(second, "prompt", { sessionId, text: "/draft" })).status).toBe(202);
    const command = await nextAction("command");
    expect(await claim(first, command.id)).toEqual({ status: "other" });
    expect(await claim(second, command.id)).toEqual({ status: "claimed" });
    expect((await acknowledge(second, command.id)).status).toBe(200);
    const trigger = Reflect.get(globalThis, "goldfinchLaterEditor") as () => void;
    trigger();
    const background = await nextAction("background");
    expect(await claim(first, background.id)).toEqual({ status: "review" });
    expect(await claim(first, background.id, true)).toEqual({ status: "claimed" });
    expect((await acknowledge(first, background.id)).status).toBe(200);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toMatch(/another frontend/i);
  } finally {
    try {
      await handler.close();
    } finally {
      Reflect.deleteProperty(globalThis, "goldfinchLaterEditor");
    }
  }
}, 15_000);
