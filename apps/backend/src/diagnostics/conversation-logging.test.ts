import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { reset } from "@logtape/logtape";
import { createConversation } from "../pi/conversation/conversation";
import * as piSession from "../pi/sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../pi/test-fixture";
import { startBackendLogging } from "./logging";
import { payloadDirectory } from "../test-support/logging";
import { within } from "../test-support/wait";

afterEach(async () => {
  await cleanupFixtures();
  await reset();
});

it.each([true, false])("logs content-free outcomes with debug=%s", async (debug) => {
  const { root, cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ retry: { enabled: false } }));
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => {
      pi.on("session_start", (_event, ctx) => ctx.ui.notify("private extension notice", "error"));
      pi.registerCommand("broken", { handler: async () => {
        throw new Error("private extension failure");
      } });
    };`,
  );
  const directory = join(root, "logs");
  await mkdir(directory);
  const logging = await startBackendLogging(directory, "fixture", debug, () => {});
  if (debug) logging.setFullPayload(true);
  const { fauxProvider, fauxAssistantMessage } = await loadFaux();
  const provider = fauxProvider({ tokensPerSecond: 100, tokenSize: { min: 1, max: 1 } });
  const original = piSession.startPiSession;
  const start = spyOn(piSession, "startPiSession").mockImplementation((options) =>
    original({
      ...options,
      bindings: (session) => {
        session.agent.streamFunction = provider.provider.streamSimple;
        return typeof options.bindings === "function"
          ? options.bindings(session)
          : options.bindings;
      },
    }),
  );
  let streaming!: () => void;
  let observeStreaming = false;
  const started = new Promise<void>((resolve) => (streaming = resolve));
  const conversation = createConversation(
    (event) => {
      if (
        observeStreaming &&
        event.type === "conversation-event" &&
        event.event.type === "message_update"
      )
        streaming();
    },
    () => {},
    logging.logger,
  );
  try {
    expect(await conversation.open(manager)).toBe(true);
    await rejects(conversation.prompt(manager.getSessionId(), "/broken"));
    provider.setResponses([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "private provider failure" }),
    ]);
    await conversation.prompt(manager.getSessionId(), "private first prompt");
    provider.setResponses([
      fauxAssistantMessage("private response long enough for a queued message"),
      fauxAssistantMessage("private follow up response"),
    ]);
    observeStreaming = true;
    const first = conversation.prompt(manager.getSessionId(), "private second prompt");
    await within(started, "fixture streaming");
    await conversation.prompt(
      manager.getSessionId(),
      "private queued prompt",
      undefined,
      "followUp",
    );
    await first;
  } finally {
    try {
      await conversation.close();
    } finally {
      start.mockRestore();
      await logging.close();
    }
  }
  const log = await readFile(join(directory, "backend.log"), "utf8");
  for (const message of [
    "Extension reported an error",
    "Extension execution failed",
    "Agent response failed",
    "Agent response finished",
  ])
    expect(log).toContain(message);
  for (const message of [
    "Session startup started",
    "Session startup completed",
    "Session queue changed",
  ]) {
    if (debug) expect(log).toContain(message);
    else expect(log).not.toContain(message);
  }
  expect(log).not.toContain("private");
  expect(log).not.toContain(cwd);
  expect(log).not.toContain(agentDir);
  const payload = await readFile(join(await payloadDirectory(directory), "payload.log"), "utf8");
  if (debug) expect(payload).toContain("private first prompt");
  else expect(payload).not.toContain("private");
});
