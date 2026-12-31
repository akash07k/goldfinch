import { afterEach, expect, it } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateConversationEvent, validateSessionDiscovery } from "contracts";
import { allowFixtureOrigin, cleanupFixtures, fixture } from "../../../pi/test-fixture";
import { waitFor, within } from "../../../test-support/wait";
import { createFoundationHandler } from "../../foundation";
import { startFoundationListener } from "../../listener";
import { createSessionDiscovery } from "./session-discovery";
import { createChatWorkspaces } from "../../../pi/sessions/chat-workspace";
import { createSessionVisits } from "../../../pi/sessions/discovery/session-visits";

afterEach(cleanupFixtures);

function rawEvents(reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) {
  const decoder = new TextDecoder();
  let buffer = "";
  return async () => {
    while (true) {
      while (!buffer.includes("\n\n")) {
        const { done, value } = await reader.read();
        if (done) throw new Error("Discovery stream ended unexpectedly");
        buffer += decoder.decode(value, { stream: true });
      }
      const end = buffer.indexOf("\n\n");
      const event = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const name = event.split("\n").find((line) => line.startsWith("event: "));
      const data = event.split("\n").find((line) => line.startsWith("data: "));
      if (!name || !data) throw new Error("Event has no name or data");
      return { name: name.slice(7), data: JSON.parse(data.slice(6)) as unknown };
    }
  };
}

function events(reader: Pick<ReadableStreamDefaultReader<Uint8Array>, "read">) {
  const next = rawEvents(reader);
  return async () => {
    while (true) {
      const event = await next();
      if (event.name === "session-discovery") return validateSessionDiscovery(event.data);
    }
  };
}

function beforeTimeout<T>(promise: Promise<T>): Promise<T> {
  return within(promise, "discovery");
}

it("bounds serialized first-message previews without changing stored history", async () => {
  const { root, cwd } = await fixture(false);
  const sessionRoot = join(root, "preview-sessions");
  const exact = "x".repeat(32 * 1024 - Buffer.byteLength(JSON.stringify({ firstMessage: "" })));
  const prompts = ['"\\\n'.repeat(20_000), "🐦".repeat(12_000), "short prompt", exact, `${exact}x`];
  const sessions = prompts.map((content) => {
    const manager = SessionManager.create(cwd, sessionRoot);
    manager.appendMessage({ role: "user", content, timestamp: Date.now() });
    return manager;
  });
  const published: string[] = [];
  const errors: Error[] = [];
  const discovery = createSessionDiscovery(
    () => ({ ...defaultSettings, sessionRoots: [sessionRoot] }),
    async () => ({ cwds: [], errors: [] }),
    () => [],
    (error) => errors.push(error),
    (value) => published.push(value),
  );
  try {
    discovery.start();
    await waitFor(() => published.length > 0, "bounded discovery");
    const snapshot = validateSessionDiscovery(JSON.parse(published[0]!) as unknown);
    if (snapshot.type !== "session-discovery") throw new Error("Expected discovery snapshot");
    for (const [index, manager] of sessions.entries()) {
      const prompt = prompts[index];
      if (prompt === undefined) throw new Error("Missing prompt");
      const session = snapshot.directories
        .flatMap((directory) => directory.sessions)
        .find((item) => item.path === manager.getSessionFile());
      if (!session) throw new Error("Missing session");
      const preview = session.firstMessage;
      expect(
        Buffer.byteLength(JSON.stringify({ firstMessage: preview }), "utf8"),
      ).toBeLessThanOrEqual(32 * 1024);
      if (index < 2 || index === 4) {
        expect(preview.endsWith("...")).toBe(true);
        expect(prompt.startsWith(preview.slice(0, -3))).toBe(true);
        expect(preview.slice(0, -3).endsWith("\ud83d")).toBe(false);
      } else {
        expect(preview).toBe(prompt);
      }
      expect(await readFile(manager.getSessionFile()!, "utf8")).toContain(JSON.stringify(prompt));
    }
    expect(errors).toEqual([]);
  } finally {
    await discovery.close();
  }
});

it("labels saved chat workspaces in discovery", async () => {
  const { root } = await fixture(false);
  const chats = createChatWorkspaces(root);
  const cwd = await chats.create();
  const session = SessionManager.create(cwd);
  session.appendMessage({ role: "user", content: "Chat history", timestamp: Date.now() });
  let latest: ReturnType<typeof validateSessionDiscovery> | undefined;
  const errors: Error[] = [];
  const discovery = createSessionDiscovery(
    () => defaultSettings,
    async () => ({ cwds: [], errors: [] }),
    () => [],
    (error) => errors.push(error),
    (data) => {
      latest = validateSessionDiscovery(JSON.parse(data));
    },
    (path) => chats.isChat(path),
  );
  try {
    discovery.start();
    const snapshot = await waitFor(
      () => (latest?.type === "session-discovery" ? latest : undefined),
      "the chat discovery snapshot",
    );
    if (snapshot.type !== "session-discovery") throw new Error("Missing session discovery");
    expect(snapshot.directories.find((directory) => directory.cwd === cwd)).toMatchObject({
      kind: "chat",
      sessions: [expect.objectContaining({ path: session.getSessionFile() })],
    });
    expect(errors).toEqual([]);
  } finally {
    await discovery.close();
  }
});

it("discovers project-configured sessions from persisted visits after restart", async () => {
  const { root, cwd } = await fixture(false);
  const sessionRoot = join(root, "project-sessions");
  await writeFile(join(cwd, ".pi", "settings.json"), JSON.stringify({ sessionDir: sessionRoot }));
  const session = SessionManager.create(cwd, sessionRoot);
  session.appendMessage({ role: "user", content: "visited", timestamp: Date.now() });
  const sessionFile = session.getSessionFile()!;
  await createSessionVisits(root).record({ cwd, sessionFile });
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
  const reader = (
    await handler.app.request("http://127.0.0.1:1234/api/events?discovery=1")
  ).body!.getReader();
  try {
    const snapshot = await beforeTimeout(events(reader)());
    if (snapshot.type !== "session-discovery") throw new Error("Missing session discovery");
    expect(
      snapshot.directories.flatMap((group) => group.sessions.map((item) => item.path)),
    ).toContain(sessionFile);
    expect(errors).toEqual([]);
  } finally {
    await reader.cancel();
    await handler.close();
  }
});

it("streams configured sessions, external changes, added roots, and reconnect state", async () => {
  const { root, cwd } = await fixture(false);
  const dataRoot = join(root, "data");
  const frontend = join(root, "frontend");
  const projectRoot = join(root, "project-sessions");
  const addedRoot = join(root, "added-sessions");
  await mkdir(dataRoot);
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "fixture");
  await writeFile(
    join(cwd, ".pi", "settings.json"),
    JSON.stringify({ sessionDir: join("..", "project-sessions") }),
  );
  const projectSession = SessionManager.create(cwd, projectRoot);
  projectSession.appendMessage({ role: "user", content: "project", timestamp: Date.now() });
  let settings = { ...structuredClone(defaultSettings), sessionRoots: [projectRoot] };
  const errors: Error[] = [];
  const listener = await startFoundationListener(
    join(frontend, "..", "backend", "sounds"),
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings }),
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected debug action");
    },
    dataRoot,
    async () => {
      throw new Error("Unexpected composer action");
    },
    async (sessionRoots) => (settings = { ...settings, sessionRoots }),
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
  const first = new AbortController();
  const reconnect = new AbortController();
  try {
    allowFixtureOrigin(listener.endpoint);
    expect(
      (
        await fetch(`${listener.endpoint}/api/events?discovery=1`, {
          headers: { origin: "http://attacker.example" },
        })
      ).status,
    ).toBe(403);
    const response = await beforeTimeout(
      fetch(`${listener.endpoint}/api/events?discovery=1`, { signal: first.signal }),
    );
    expect(response.status).toBe(200);
    const next = events(response.body!.getReader());
    const initial = await beforeTimeout(next());
    expect(initial.type).toBe("session-discovery");
    if (initial.type !== "session-discovery") throw new Error("Expected discovery snapshot");
    expect(initial.directories[0]?.sessions.map((session) => session.path)).toEqual([
      projectSession.getSessionFile()!,
    ]);

    const branch = SessionManager.open(projectSession.getSessionFile()!, projectRoot, cwd);
    branch.createBranchedSession(projectSession.getLeafId()!);
    let branched = await beforeTimeout(next());
    while (
      branched.type !== "session-discovery" ||
      !branched.directories[0]?.sessions.some((session) => session.path === branch.getSessionFile())
    ) {
      branched = await beforeTimeout(next());
    }
    if (branched.type !== "session-discovery") throw new Error("Expected discovery snapshot");
    expect(
      branched.directories[0]?.sessions.find((session) => session.path === branch.getSessionFile()),
    ).toMatchObject({ parentSessionPath: projectSession.getSessionFile() });

    const external = SessionManager.create(cwd, projectRoot);
    external.appendMessage({ role: "user", content: "external", timestamp: Date.now() });
    let updated = await beforeTimeout(next());
    while (
      updated.type !== "session-discovery" ||
      !updated.directories[0]?.sessions.some(
        (session) => session.path === external.getSessionFile(),
      )
    ) {
      updated = await beforeTimeout(next());
    }
    const invalid = join(projectRoot, "invalid.jsonl");
    const invalidContents = "{invalid}\n";
    await writeFile(invalid, invalidContents);
    do {
      updated = await beforeTimeout(next());
    } while (
      updated.type !== "session-discovery" ||
      !updated.errors.some((error) => error.kind === "invalid-session" && error.path === invalid)
    );
    expect(await readFile(invalid, "utf8")).toBe(invalidContents);

    const added = SessionManager.create(cwd, addedRoot);
    added.appendMessage({ role: "user", content: "added", timestamp: Date.now() });
    const missing = join(root, "missing");
    const saved = await fetch(`${listener.endpoint}/api/settings/session-roots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roots: [projectRoot, addedRoot, missing] }),
    });
    expect(saved.status).toBe(200);
    do {
      updated = await beforeTimeout(next());
    } while (
      updated.type !== "session-discovery" ||
      !updated.directories[0]?.sessions.some((session) => session.path === added.getSessionFile())
    );
    expect(updated.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "storage-root", path: missing })]),
    );
    first.abort();
    const reconnected = await beforeTimeout(
      fetch(`${listener.endpoint}/api/events?discovery=1`, { signal: reconnect.signal }),
    );
    const restored = await beforeTimeout(events(reconnected.body!.getReader())());
    expect(restored).toEqual(updated);
    expect(errors).toEqual([]);
    await beforeTimeout(listener.close());
  } finally {
    first.abort();
    reconnect.abort();
    await listener.close();
  }
});

it("keeps both frontends' project-specific sessions discoverable", async () => {
  const { root, cwd, agentDir } = await fixture();
  const secondCwd = join(root, "other-project");
  await mkdir(join(secondCwd, ".pi"), { recursive: true });
  const roots = [join(root, "first-sessions"), join(root, "second-sessions")];
  await Promise.all(
    [cwd, secondCwd].map((project, index) =>
      writeFile(
        join(project, ".pi", "settings.json"),
        JSON.stringify({ sessionDir: roots[index] }),
      ),
    ),
  );
  new ProjectTrustStore(agentDir).set(cwd, true);
  const sessions = [cwd, secondCwd].map((project, index) => {
    const manager = SessionManager.create(project, roots[index]);
    manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
    return manager;
  });
  const errors: Error[] = [];
  const unused = async () => {
    throw new Error("Unexpected settings action");
  };
  const handler = createFoundationHandler(
    () => ({ type: "foundation-state", appVersion: "1", settings: defaultSettings }),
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
    (id) => id === "first" || id === "second",
  );
  const reader = (
    await handler.app.request("http://127.0.0.1:1234/api/events?discovery=1&controller=first")
  ).body!.getReader();
  const next = events(reader);
  try {
    for (const [index, manager] of sessions.entries()) {
      const response = await handler.app.request("http://127.0.0.1:1234/api/conversation/open", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goldfinch-controller": index === 0 ? "first" : "second",
        },
        body: JSON.stringify({ cwd: manager.getCwd(), sessionFile: manager.getSessionFile() }),
      });
      expect(response.status).toBe(202);
    }
    let snapshot;
    do {
      snapshot = await beforeTimeout(next());
    } while (
      snapshot.type !== "session-discovery" ||
      !snapshot.directories.some((group) =>
        group.sessions.some((session) => session.path === sessions[1]!.getSessionFile()),
      )
    );
    expect(
      snapshot.directories.flatMap((group) => group.sessions.map((session) => session.path)),
    ).toEqual(expect.arrayContaining(sessions.map((manager) => manager.getSessionFile())));
    expect(errors).toEqual([]);
  } finally {
    await reader.cancel();
    await handler.close();
  }
});

it("ignores invalid legacy selection data when discovering sessions", async () => {
  const { root } = await fixture(false);
  const dataRoot = join(root, "data");
  const frontend = join(root, "frontend");
  await mkdir(dataRoot);
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "fixture");
  await writeFile(join(dataRoot, "conversation.json"), "invalid");
  let settings = structuredClone(defaultSettings);
  const errors: Error[] = [];
  const listener = await startFoundationListener(
    join(frontend, "..", "backend", "sounds"),
    () => ({ type: "foundation-state", appVersion: "0.1.0", settings }),
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected debug action");
    },
    dataRoot,
    async () => {
      throw new Error("Unexpected composer action");
    },
    async (sessionRoots) => (settings = { ...settings, sessionRoots }),
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
  const controller = new AbortController();
  try {
    allowFixtureOrigin(listener.endpoint);
    const response = await beforeTimeout(
      fetch(`${listener.endpoint}/api/events?discovery=1`, { signal: controller.signal }),
    );
    const next = events(response.body!.getReader());
    expect(await beforeTimeout(next())).toMatchObject({ type: "session-discovery" });
    expect(errors).toEqual([]);
    const emptied = await fetch(`${listener.endpoint}/api/settings/session-roots`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roots: [] }),
    });
    expect(emptied.status).toBe(200);
    expect((await beforeTimeout(next())).type).toBe("session-discovery");
    expect(await readFile(join(dataRoot, "conversation.json"), "utf8")).toBe("invalid");
  } finally {
    controller.abort();
    await listener.close();
  }
});

it("reports a failed discovery scan and recovers after a refresh", async () => {
  await fixture(false);
  let fail = true;
  const errors: Error[] = [];
  const events: string[] = [];
  const discovery = createSessionDiscovery(
    () => defaultSettings,
    async () => {
      if (fail) throw new Error("Cannot determine working directory");
      return { cwds: [], errors: [] };
    },
    () => [],
    (error) => errors.push(error),
    (event) => events.push(event),
  );
  async function discoveryAt(count: number) {
    await waitFor(() => events.length >= count, `${count} discovery events`);
    return validateSessionDiscovery(JSON.parse(events[count - 1]!) as unknown);
  }
  try {
    discovery.start();
    expect((await discoveryAt(1)).type).toBe("session-discovery-error");
    expect(errors[0]?.message).toContain("Cannot determine working directory");
    fail = false;
    await discovery.refresh();
    expect((await discoveryAt(2)).type).toBe("session-discovery");
  } finally {
    await discovery.close();
  }
});

it("reports external changes to a retained session and restores the warning after reconnect", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const frontend = join(root, "frontend");
  const sessionRoot = join(root, "sessions");
  await mkdir(frontend);
  await writeFile(join(frontend, "index.html"), "fixture");
  const manager = SessionManager.create(cwd, sessionRoot);
  manager.appendMessage({ role: "user", content: "history", timestamp: Date.now() });
  const sessionFile = manager.getSessionFile()!;
  const settings = { ...defaultSettings, sessionRoots: [sessionRoot] };
  const errors: Error[] = [];
  const listener = await startFoundationListener(
    join(frontend, "..", "backend", "sounds"),
    () => ({ type: "foundation-state", appVersion: "1", settings }),
    (error) => errors.push(error),
    async () => {
      throw new Error("Unexpected settings action");
    },
    root,
    async () => {
      throw new Error("Unexpected settings action");
    },
    async () => {
      throw new Error("Unexpected settings action");
    },
    async () => {
      throw new Error("Unexpected navigation action");
    },
    async () => {
      throw new Error("Unexpected accessibility action");
    },
  );
  const controller = new AbortController();
  const reconnect = new AbortController();
  try {
    allowFixtureOrigin(listener.endpoint);
    const stream = await beforeTimeout(
      fetch(`${listener.endpoint}/api/events?discovery=1`, { signal: controller.signal }),
    );
    const next = rawEvents(stream.body!.getReader());
    let event = await beforeTimeout(next());
    while (event.name !== "session-discovery") event = await beforeTimeout(next());
    const initial = validateSessionDiscovery(event.data);
    expect(initial.type).toBe("session-discovery");
    if (initial.type !== "session-discovery") throw new Error("Expected discovery");
    expect(initial.errors.some((error) => error.kind === "external-change")).toBe(false);
    const opened = await fetch(`${listener.endpoint}/api/conversation/open`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, sessionFile }),
    });
    expect(opened.status).toBe(202);
    while (true) {
      event = await beforeTimeout(next());
      if (event.name !== "conversation-state") continue;
      const state = validateConversationEvent(event.data);
      if (state.type === "conversation-state" && state.session?.status === "ready") break;
      if (state.type === "conversation-state" && state.session?.status === "failed") {
        throw new Error(JSON.stringify(state.session.diagnostics));
      }
    }
    const renamed = await fetch(`${listener.endpoint}/api/conversation/rename`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd, sessionFile, name: "From Goldfinch" }),
    });
    expect(renamed.status).toBe(200);
    while (true) {
      event = await beforeTimeout(next());
      if (event.name !== "session-discovery") continue;
      const snapshot = validateSessionDiscovery(event.data);
      if (
        snapshot.type === "session-discovery" &&
        snapshot.directories.some((directory) =>
          directory.sessions.some((session) => session.name === "From Goldfinch"),
        )
      ) {
        expect(snapshot.errors.some((error) => error.kind === "external-change")).toBe(false);
        break;
      }
    }
    const external = SessionManager.open(sessionFile, undefined, cwd);
    external.appendSessionInfo("Changed externally");
    const changed = await readFile(sessionFile);
    let warning;
    do {
      event = await beforeTimeout(next());
      if (event.name !== "session-discovery") continue;
      const snapshot = validateSessionDiscovery(event.data);
      if (snapshot.type === "session-discovery") {
        warning = snapshot.errors.find(
          (error) => error.kind === "external-change" && error.path === sessionFile,
        );
      }
    } while (!warning);
    expect(warning.message).toContain("Restart before reopening");
    expect(await readFile(sessionFile)).toEqual(changed);
    const restored = await beforeTimeout(
      fetch(`${listener.endpoint}/api/events?discovery=1`, { signal: reconnect.signal }),
    );
    const latest = await beforeTimeout(events(restored.body!.getReader())());
    expect(latest).toMatchObject({
      type: "session-discovery",
      errors: expect.arrayContaining([warning]),
    });
    expect(errors).toEqual([]);
  } finally {
    controller.abort();
    reconnect.abort();
    await listener.close();
  }
});
