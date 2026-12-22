import { afterEach, expect, it } from "bun:test";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateSessionBranchResult } from "contracts";
import { cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { waitFor } from "../../../test-support/wait";
import { createFoundationHandler } from "../../foundation";

afterEach(cleanupFixtures);

it("releases a cleared source only after the destination is selected and no other frontend views it", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const source = SessionManager.create(cwd, join(root, "sessions"));
  source.appendMessage({ role: "user", content: "Keep history", timestamp: 1 });
  const sourceFile = source.getSessionFile()!;
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected action");
  };
  const app = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings: defaultSettings }),
    () => "http://127.0.0.1:1234",
    (error) => errors.push(error),
    unused,
    root,
    unused,
    unused,
    unused,
    unused,
  );
  const post = (path: string, value: unknown, controller: string) =>
    app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": controller },
      body: JSON.stringify(value),
    });
  try {
    expect((await post("open", { cwd, sessionFile: sourceFile }, "one")).status).toBe(202);
    await waitFor(
      () => app.conversation.snapshot().session?.status === "ready",
      "the source session",
    );
    expect((await post("open", { cwd, sessionFile: sourceFile }, "two")).status).toBe(202);
    const response = await post(
      "branch",
      { sessionId: source.getSessionId(), kind: "clear" },
      "one",
    );
    const destination = validateSessionBranchResult(await response.json());
    if (destination.status !== "created") throw new Error("Unexpectedly cancelled");
    const release = { sessionId: source.getSessionId(), destinationId: destination.sessionId };
    expect((await post("branch/release", release, "one")).status).toBe(409);
    expect((await post("open", { cwd, sessionFile: destination.sessionFile }, "one")).status).toBe(
      202,
    );
    const shared = await post("branch/release", release, "one");
    expect(await shared.json()).toEqual({ status: "shared" });
    expect(app.conversation.snapshot(source.getSessionId()).session?.status).toBe("ready");
    expect((await post("open", { cwd, sessionFile: destination.sessionFile }, "two")).status).toBe(
      202,
    );
    const released = await post("branch/release", release, "one");
    expect(await released.json()).toEqual({ status: "released" });
    expect(app.conversation.snapshot(source.getSessionId()).session?.status).toBe("closed");
    expect(await Bun.file(sourceFile).text()).toContain("Keep history");
    expect((await post("open", { cwd, sessionFile: sourceFile }, "one")).status).toBe(202);
    await waitFor(
      () => app.conversation.snapshot(source.getSessionId()).session?.status === "ready",
      "the reopened source session",
    );
    expect(app.conversation.snapshot(source.getSessionId()).session?.status).toBe("ready");
  } finally {
    await app.close();
  }
  expect(errors).toEqual([]);
});
