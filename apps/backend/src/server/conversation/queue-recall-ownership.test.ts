import { afterEach, expect, it, spyOn } from "bun:test";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateConversationEvent } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import * as piSession from "../../pi/sessions/session";
import { createController } from "../connection/controller";
import { createRemoteApi } from "../connection/remote-api";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("fences queue recovery across frontend requests and preserves it after disconnect", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "session"));
  let runtime: AgentSession | undefined;
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation(async (options) => {
    const result = await original(options);
    runtime = result?.session;
    return result;
  });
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
  type Reader = Pick<ReadableStreamDefaultReader<Uint8Array>, "read" | "cancel">;
  const readers: Reader[] = [];
  const sessionId = manager.getSessionId();
  const request = (owner: string, path: string, value: unknown) =>
    app.request(`/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": owner },
      body: JSON.stringify(value),
    });
  const decoder = new TextDecoder();
  async function waitForRecall(reader: Reader, present: boolean) {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("Frontend event stream ended");
      const data = decoder
        .decode(chunk.value)
        .split("\n")
        .find((line) => line.startsWith("data: "));
      if (!data) continue;
      const event = JSON.parse(data.slice(6)) as { type?: string };
      if (event.type !== "conversation-state") continue;
      const state = validateConversationEvent(event);
      if (state.type !== "conversation-state" || state.session?.sessionId !== sessionId) continue;
      const receipt = state.session.recalls?.[0];
      if (Boolean(receipt) === present) return receipt;
    }
  }
  try {
    expect(await handler.conversation.open(manager)).toBe(true);
    if (!runtime) throw new Error("Missing session runtime");
    let steering = ["queued by either frontend"];
    spyOn(runtime, "getSteeringMessages").mockImplementation(() => [...steering]);
    spyOn(runtime, "getFollowUpMessages").mockReturnValue([]);
    spyOn(runtime, "clearQueue").mockImplementation(() => {
      const cleared = { steering, followUp: [] };
      steering = [];
      return cleared;
    });
    const acquire = async () =>
      ((await (await app.request("/api/controller", { method: "POST" })).json()) as { id: string })
        .id;
    const first = await acquire();
    const second = await acquire();
    for (const owner of [first, second]) {
      const stream = await app.request(`/api/events?controller=${owner}&session=${sessionId}`);
      readers.push(stream.body!.getReader());
    }
    await Promise.all(readers.map((reader) => waitForRecall(reader, false)));
    const observed = Promise.all(readers.map((reader) => waitForRecall(reader, true)));
    expect(await (await request(first, "recall", { sessionId })).json()).toEqual({
      ok: true,
      count: 1,
    });
    const receipts = await observed;
    expect(receipts[0]).toEqual(receipts[1]);
    expect(receipts[0]?.steering).toEqual(["queued by either frontend"]);
    const id = receipts[0]!.id;
    expect(
      await (await request(second, "recall/claim", { sessionId, id, review: false })).json(),
    ).toEqual({ status: "other" });
    expect((await request(second, "recall/acknowledge", { sessionId, id })).status).toBe(409);
    expect(
      await (await request(first, "recall/claim", { sessionId, id, review: false })).json(),
    ).toEqual({ status: "claimed" });
    expect(
      (
        await app.request("/api/controller/release", {
          method: "POST",
          headers: { "x-goldfinch-controller": first },
        })
      ).status,
    ).toBe(200);
    expect(
      await (await request(second, "recall/claim", { sessionId, id, review: false })).json(),
    ).toEqual({ status: "review" });
    expect(handler.conversation.snapshot(sessionId).session?.recalls?.[0]?.id).toBe(id);
    expect(
      await (await request(second, "recall/claim", { sessionId, id, review: true })).json(),
    ).toEqual({ status: "claimed" });
    expect((await request(first, "recall/acknowledge", { sessionId, id })).status).toBe(409);
    const cleared = waitForRecall(readers[1]!, false);
    expect((await request(second, "recall/acknowledge", { sessionId, id })).status).toBe(200);
    await cleared;
    steering = ["another queued message"];
    const third = await acquire();
    const concurrent = await Promise.all(
      [second, third].map(async (owner) => ({
        owner,
        result: (await (await request(owner, "recall", { sessionId })).json()) as {
          ok: boolean;
          count: number;
        },
      })),
    );
    expect(concurrent.map(({ result }) => result.count).sort((a, b) => a - b)).toEqual([0, 1]);
    const winner = concurrent.find(({ result }) => result.count === 1)!.owner;
    const loser = concurrent.find(({ result }) => result.count === 0)!.owner;
    const next = handler.conversation.snapshot(sessionId).session?.recalls?.[0];
    expect(next?.steering).toEqual(["another queued message"]);
    expect(
      await (
        await request(loser, "recall/claim", { sessionId, id: next!.id, review: false })
      ).json(),
    ).toEqual({ status: "other" });
    expect(
      await (
        await request(winner, "recall/claim", { sessionId, id: next!.id, review: false })
      ).json(),
    ).toEqual({ status: "claimed" });
    expect((await request(winner, "recall/acknowledge", { sessionId, id: next!.id })).status).toBe(
      200,
    );
    expect(errors).toEqual([]);
  } finally {
    await Promise.all(readers.map((reader) => reader.cancel()));
    try {
      await handler.close();
    } finally {
      start.mockRestore();
    }
  }
}, 15_000);
