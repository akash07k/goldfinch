import { afterEach, expect, it } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { setRemoteController, setRemoteMode } from "../platform/http";
import { createSessionReferences } from "./session-references";

afterEach(() => setRemoteMode(false));

function state(name: string): ConversationState {
  return {
    type: "conversation-state",
    session: {
      sessionId: "one",
      name,
      cwd: "C:\\project",
      status: "ready",
      idle: true,
      inputs: [],
      diagnostics: [],
      entries: [],
    },
  };
}

it("resolves the current name when a captured reference is presented", () => {
  const references = createSessionReferences();
  references.setConversation(state("Original"));
  const label = references.capture("one");
  references.setConversation(state("Renamed"));
  expect(label()).toBe("Renamed");
  references.setConversation({ type: "conversation-state", session: null });
  expect(label()).toBe("Unavailable session");
});

it("uses the retained session's new name while discovery still has the old name", () => {
  const references = createSessionReferences();
  references.setDiscovery({
    type: "session-discovery",
    errors: [],
    directories: [
      {
        cwd: "C:\\project",
        sessions: [
          {
            id: "one",
            path: "C:\\session",
            cwd: "C:\\project",
            name: "Original",
            firstMessage: "",
            modified: "2026-01-01",
            messageCount: 0,
          },
        ],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
  });
  references.setConversation(state("Renamed"));
  expect(references.capture("one")()).toBe("Renamed");
});

it("does not resolve a prior owner's reference against a different backend", () => {
  setRemoteMode(true);
  setRemoteController("first");
  const references = createSessionReferences();
  references.setConversation(state("Private name"));
  references.setDiscovery({
    type: "session-discovery",
    errors: [],
    directories: [
      {
        cwd: "C:\\project",
        sessions: [
          {
            id: "one",
            path: "C:\\session",
            cwd: "C:\\project",
            name: "Old discovery",
            firstMessage: "",
            modified: "2026-01-01",
            messageCount: 0,
          },
        ],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
  });
  const previous = references.capture("one");
  setRemoteController("second");
  expect(previous()).toBe("Unavailable session");
  expect(references.capture("one")()).toBe("Unavailable session");
  references.setConversation(state("Different backend"));
  expect(previous()).toBe("Unavailable session");
  expect(references.capture("one")()).toBe("Different backend");
});
