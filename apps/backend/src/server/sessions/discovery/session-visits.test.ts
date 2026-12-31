import { afterEach, expect, it } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import {
  defaultSettings,
  validateSelectionResponse,
  validateSessionDiscovery,
  validateSessionVisits,
} from "contracts";
import { cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { waitFor, within } from "../../../test-support/wait";
import { createFoundationHandler } from "../../foundation";

afterEach(cleanupFixtures);

function handler(root: string, errors: Error[]) {
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  return createFoundationHandler(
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
}

async function waitReady(instance: ReturnType<typeof handler>) {
  await waitFor(() => {
    const session = instance.conversation.snapshot().session;
    if (session?.status === "failed") throw new Error(JSON.stringify(session.diagnostics));
    return session?.status === "ready";
  }, "the session");
}

it("records selected sessions in visit order and reloads them after restart", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "first"));
  const second = SessionManager.create(cwd, join(root, "second"));
  first.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
  second.appendMessage({ role: "user", content: "second", timestamp: Date.now() });
  const firstFile = first.getSessionFile()!;
  const secondFile = second.getSessionFile()!;
  const errors: Error[] = [];
  const app = handler(root, errors);
  const post = (path: string, body: unknown) =>
    app.app.request(`http://127.0.0.1:1234/api/conversation/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const visits = async (instance: ReturnType<typeof handler>) =>
    validateSessionVisits(
      await (await instance.app.request("http://127.0.0.1:1234/api/conversation/visits")).json(),
    ).visits;
  try {
    expect((await post("open", { cwd, sessionFile: firstFile })).status).toBe(202);
    await waitReady(app);
    expect((await post("open", { cwd, sessionFile: secondFile })).status).toBe(202);
    await waitReady(app);
    expect(await visits(app)).toEqual([
      { cwd, sessionFile: secondFile },
      { cwd, sessionFile: firstFile },
    ]);
    expect((await post("rename", { cwd, sessionFile: firstFile, name: "Background" })).status).toBe(
      200,
    );
    expect(await visits(app)).toEqual([
      { cwd, sessionFile: secondFile },
      { cwd, sessionFile: firstFile },
    ]);
    expect((await post("open", { cwd, sessionFile: firstFile })).status).toBe(202);
    await waitReady(app);
    expect(await visits(app)).toEqual([
      { cwd, sessionFile: firstFile },
      { cwd, sessionFile: secondFile },
    ]);
  } finally {
    await app.close();
  }
  const restarted = handler(root, errors);
  try {
    expect(await visits(restarted)).toEqual([
      { cwd, sessionFile: firstFile },
      { cwd, sessionFile: secondFile },
    ]);
    expect(errors).toEqual([]);
  } finally {
    await restarted.close();
  }
});

it("keeps the selection and reports a failed visit-history write", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "session"));
  manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  const sessionFile = manager.getSessionFile()!;
  await writeFile(join(root, "session-visits.toml"), "invalid = [");
  const errors: Error[] = [];
  const app = handler(root, errors);
  try {
    const response = await app.app.request("http://127.0.0.1:1234/api/conversation/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, sessionFile }),
    });

    expect(response.status).toBe(422);
    expect(await response.text()).toContain("The session is open");
    const selection = validateSelectionResponse(
      await (await app.app.request("http://127.0.0.1:1234/api/conversation/selection")).json(),
    ).selection;
    expect(selection?.sessionFile).toBe(sessionFile);
    expect(errors.some((error) => error.message.includes("Invalid session visits"))).toBe(true);
  } finally {
    await app.close();
  }
});

it("reports invalid visits without hiding sessions in other roots", async () => {
  const { root, cwd } = await fixture(false);
  const session = SessionManager.create(cwd);
  session.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  const file = join(root, "session-visits.toml");
  await writeFile(file, "invalid = [");
  const errors: Error[] = [];
  const app = handler(root, errors);
  const reader = (
    await app.app.request("http://127.0.0.1:1234/api/events?discovery=1")
  ).body!.getReader();
  try {
    const snapshot = await within(
      (async () => {
        let buffer = "";
        const decoder = new TextDecoder();
        while (true) {
          const { value, done } = await reader.read();
          if (done) throw new Error("Discovery stream ended unexpectedly");
          buffer += decoder.decode(value, { stream: true });
          const match = /event: session-discovery\ndata: ([^\n]+)/.exec(buffer);
          if (match) return validateSessionDiscovery(JSON.parse(match[1]!));
        }
      })(),
      "discovery with invalid visits",
    );
    if (snapshot.type !== "session-discovery") throw new Error("Missing session discovery");
    expect(
      snapshot.directories.flatMap((group) => group.sessions.map((entry) => entry.path)),
    ).toContain(session.getSessionFile()!);
    expect(snapshot.errors).toContainEqual(
      expect.objectContaining({
        path: file,
        message: expect.stringContaining("recent session visits"),
      }),
    );
    expect(errors.some((error) => error.message.includes("Invalid session visits"))).toBe(true);
    expect(await Bun.file(file).text()).toBe("invalid = [");
  } finally {
    await reader.cancel();
    await app.close();
  }
});
