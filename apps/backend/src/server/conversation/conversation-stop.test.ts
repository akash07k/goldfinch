import { afterEach, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { defaultSettings } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { testTempRoot } from "../../test-support/temp";
import { waitFor } from "../../test-support/wait";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("stops the originating session and rejects invalid or stale Stop requests", async () => {
  const { cwd, agentDir } = await fixture();
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-stop-test-"));
  const errors: Error[] = [];
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected debug action");
    },
    root,
    async () => {
      throw new Error("Unexpected composer action");
    },
    async () => {
      throw new Error("Unexpected session roots action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
  const post = (path: string, value: unknown) =>
    handler.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  try {
    expect(handler.conversation.prepareQuit()).toEqual([]);
    expect((await post("open", { cwd })).status).toBe(409);
    handler.conversation.cancelQuit();
    expect((await post("open", { cwd })).status).toBe(202);
    await waitFor(
      () => Boolean(handler.conversation.snapshot().session?.inputs.length),
      "the first session's input request",
    );
    const sessionId = handler.conversation.snapshot().session!.sessionId;
    expect((await post("stop", {})).status).toBe(400);
    expect((await post("stop", { sessionId: "stale" })).status).toBe(409);
    expect(handler.conversation.snapshot().session?.inputs).toHaveLength(1);
    expect((await post("open", { cwd })).status).toBe(202);
    await waitFor(
      () => Boolean(handler.conversation.snapshot().session?.inputs.length),
      "the second session's input request",
    );
    const otherId = handler.conversation.snapshot().session!.sessionId;
    expect(otherId).not.toBe(sessionId);
    expect((await post("stop", { sessionId })).status).toBe(200);
    expect(handler.conversation.snapshot().session?.sessionId).toBe(otherId);
    expect(handler.conversation.snapshot().session?.inputs).toHaveLength(1);
    expect((await post("stop", { sessionId: otherId })).status).toBe(200);
    await waitFor(
      () => handler.conversation.snapshot().session?.status === "failed",
      "the stopped session to fail",
    );
    expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
    expect(errors).toEqual([]);
  } finally {
    await handler.close();
    await rm(root, { recursive: true });
  }
});
