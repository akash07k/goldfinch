import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";
import { defaultSettings, validateConversationEvent } from "contracts";
import { cleanupFixtures, fixture } from "../../pi/test-fixture";
import { createController } from "../connection/controller";
import { createRemoteApi } from "../connection/remote-api";
import { createFoundationHandler } from "../foundation";

afterEach(cleanupFixtures);

it("reopens a frontend's session after restart even when another session was saved last", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const first = SessionManager.create(cwd, join(root, "sessions"));
  first.appendMessage({ role: "user", content: "First history", timestamp: 1 });
  const second = SessionManager.create(cwd, join(root, "sessions"));
  second.appendMessage({ role: "user", content: "Second history", timestamp: 2 });
  const legacy = JSON.stringify({
    cwd,
    sessionFile: second.getSessionFile()!,
    persistence: "persisted",
    draft: "Second draft",
  });
  const legacyPath = join(root, "conversation.json");
  await writeFile(legacyPath, legacy);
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
  try {
    const lease = await app.request("/api/controller", { method: "POST" });
    const { id } = (await lease.json()) as { id: string };
    const headers = { "content-type": "application/json", "x-goldfinch-controller": id };
    const reader = (
      await app.request(`/api/events?controller=${id}&session=${first.getSessionId()}`)
    ).body!.getReader();
    expect(await (await app.request("/api/conversation/selection", { headers })).json()).toEqual({
      selection: null,
    });
    const open = await app.request("/api/conversation/open", {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd, sessionFile: first.getSessionFile() }),
    });
    expect(open.status).toBe(202);
    expect(await open.json()).toEqual({ sessionId: first.getSessionId() });
    const decoder = new TextDecoder();
    while (true) {
      const event = await reader.read();
      if (event.done) throw new Error("Event stream ended");
      const text = decoder.decode(event.value);
      if (!text.includes("event: conversation-state\n")) continue;
      const data = text
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice(6);
      if (!data) throw new Error("Invalid conversation state");
      const state = validateConversationEvent(JSON.parse(data));
      if (state.type === "conversation-state" && state.session?.status === "ready") {
        expect(state.session.sessionId).toBe(first.getSessionId());
        break;
      }
    }
    expect(await readFile(legacyPath, "utf8")).toBe(legacy);
    const otherLease = await app.request("/api/controller", { method: "POST" });
    const other = (await otherLease.json()) as { id: string };
    const otherHeaders = {
      "content-type": "application/json",
      "x-goldfinch-controller": other.id,
    };
    const newReader = (await app.request(`/api/events?controller=${other.id}`)).body!.getReader();
    expect(
      await (await app.request("/api/conversation/selection", { headers: otherHeaders })).json(),
    ).toEqual({ selection: null });
    await newReader.cancel();
    const otherReader = (
      await app.request(`/api/events?controller=${other.id}&session=${second.getSessionId()}`)
    ).body!.getReader();
    const otherOpen = await app.request("/api/conversation/open", {
      method: "POST",
      headers: otherHeaders,
      body: JSON.stringify({ cwd, sessionFile: second.getSessionFile() }),
    });
    expect(otherOpen.status).toBe(202);
    expect(await otherOpen.json()).toEqual({ sessionId: second.getSessionId() });
    expect(
      await (await app.request("/api/conversation/selection", { headers })).json(),
    ).toMatchObject({ selection: { sessionFile: first.getSessionFile() } });
    expect(
      await (await app.request("/api/conversation/selection", { headers: otherHeaders })).json(),
    ).toMatchObject({ selection: { sessionFile: second.getSessionFile(), draft: "" } });
    expect(await readFile(legacyPath, "utf8")).toBe(legacy);
    const missing = await app.request("/api/conversation/open", {
      method: "POST",
      headers,
      body: JSON.stringify({ cwd, sessionFile: join(root, "missing.jsonl") }),
    });
    expect(missing.status).toBe(422);
    expect(
      await (await app.request("/api/conversation/selection", { headers })).json(),
    ).toMatchObject({ selection: { sessionFile: first.getSessionFile() } });
    await otherReader.cancel();
    await reader.cancel();
  } finally {
    await handler.close();
  }
}, 10_000);
