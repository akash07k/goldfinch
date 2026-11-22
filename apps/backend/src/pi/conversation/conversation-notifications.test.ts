import { afterEach, expect, it, spyOn } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import type { ConversationEvent } from "contracts";
import { createConversationAnnouncements } from "contracts";
import { createConversation } from "./conversation";
import * as piSession from "../sessions/session";
import { cleanupFixtures, fixture, loadFaux } from "../test-fixture";

afterEach(cleanupFixtures);

it.each(["failure", "retry", "stop", "missed-failure", "missed-stop", "missed-overflow"] as const)(
  "reports %s from actual Pi events and snapshots",
  async (scenario) => {
    const { cwd, agentDir, root } = await fixture();
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({
        retry: {
          enabled: true,
          maxRetries: 1,
          baseDelayMs: scenario === "stop" || scenario === "missed-stop" ? 3000 : 50,
        },
      }),
    );
    if (scenario === "missed-overflow") {
      await writeFile(
        join(cwd, ".pi", "extensions", "fixture.js"),
        `export default (pi) => pi.on("session_before_compact", () => ({ cancel: true }));`,
      );
    }
    new ProjectTrustStore(agentDir).set(cwd, true);
    const manager = SessionManager.create(cwd, join(root, "sessions"));
    const { fauxProvider, fauxAssistantMessage } = await loadFaux();
    const provider = fauxProvider({ provider: "anthropic", api: "anthropic-messages" });
    const retry = scenario === "retry" || scenario === "stop" || scenario === "missed-stop";
    provider.setResponses([
      fauxAssistantMessage("", {
        stopReason: "error",
        errorMessage: retry
          ? "rate limit 429"
          : scenario === "missed-overflow"
            ? "too many tokens"
            : "denied",
      }),
      ...(scenario === "retry" ? [fauxAssistantMessage("Recovered")] : []),
    ]);
    const original = piSession.startPiSession;
    let session: AgentSession | undefined;
    const spy = spyOn(piSession, "startPiSession").mockImplementation((options) =>
      original({
        ...options,
        bindings: (value) => {
          session = value;
          value.agent.streamFunction = provider.provider.streamSimple;
          return typeof options.bindings === "function"
            ? options.bindings(value)
            : options.bindings;
        },
      }),
    );
    const spoken: string[] = [];
    const events: ConversationEvent[] = [];
    const errors: Error[] = [];
    const announcements = createConversationAnnouncements((message) => spoken.push(message));
    let connected = true;
    const conversation = createConversation(
      (event) => {
        events.push(event);
        if (connected) announcements.receive(event);
      },
      (error) => errors.push(error),
    );
    try {
      expect(await conversation.open(manager)).toBe(true);
      if (!session) throw new Error("Missing session fixture");
      if (scenario === "missed-failure" || scenario === "missed-overflow") {
        announcements.disconnect();
        connected = false;
      }
      const prompt = conversation.prompt(manager.getSessionId(), "Fixture");
      if (scenario === "stop" || scenario === "missed-stop") {
        const deadline = Date.now() + 3000;
        while (!session.isRetrying) {
          if (Date.now() > deadline) throw new Error("Timed out waiting for retry");
          await Bun.sleep(5);
        }
        if (scenario === "missed-stop") {
          announcements.disconnect();
          connected = false;
        }
        await conversation.stop(manager.getSessionId());
      }
      await prompt;
      const sessionFile = manager.getSessionFile();
      if (!sessionFile) throw new Error("Missing session file");
      const history = SessionManager.open(sessionFile).getBranch();
      expect(
        history.some(
          (entry) =>
            entry.type === "message" &&
            entry.message.role === "assistant" &&
            entry.message.stopReason === "error",
        ),
      ).toBe(true);
      if (retry) expect(history.some((entry) => entry.type === "context_edit")).toBe(true);
      if (scenario === "missed-overflow") {
        expect(history.some((entry) => entry.type === "context_edit")).toBe(true);
      }
      connected = true;
      announcements.receive(conversation.snapshot());
      if (scenario === "retry") expect(provider.state.callCount).toBe(2);
      expect(spoken).toEqual([
        ...(scenario === "missed-failure" || scenario === "missed-overflow"
          ? []
          : ["Message submitted."]),
        ...(scenario === "retry"
          ? ["Session Fixture: Response finished."]
          : scenario === "stop"
            ? ["Session Fixture: Response stopped."]
            : scenario === "missed-stop"
              ? []
              : ["Session Fixture: Response failed."]),
      ]);
      announcements.disconnect();
      announcements.receive(conversation.snapshot());
      expect(
        spoken.filter((message) => message === "Session Fixture: Response failed."),
      ).toHaveLength(
        scenario === "failure" || scenario === "missed-failure" || scenario === "missed-overflow"
          ? 1
          : 0,
      );
      expect(
        events.some(
          (event) => event.type === "conversation-event" && event.event.type === "agent_settled",
        ),
      ).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      try {
        await conversation.close();
      } finally {
        spy.mockRestore();
      }
    }
  },
);
