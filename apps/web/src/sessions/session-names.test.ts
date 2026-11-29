import { expect, it } from "vite-plus/test";
import type { ConversationState, SessionDiscovery } from "contracts";
import { sessionMessage, sessionNames, sessionReference } from "./session-names";

it("resolves current and discovered names without modifying either source", () => {
  const conversation: ConversationState = {
    type: "conversation-state",
    session: {
      sessionId: "active",
      cwd: "C:\\project",
      status: "ready",
      idle: true,
      inputs: [],
      diagnostics: [],
      entries: [],
      name: "Current",
    },
    background: [
      {
        sessionId: "background",
        cwd: "C:\\project",
        status: "ready",
        idle: true,
        waiting: false,
        inputs: [],
        diagnostics: [],
      },
    ],
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    errors: [],
    directories: [
      {
        cwd: "C:\\project",
        sessions: [
          {
            id: "active",
            path: "C:\\active",
            cwd: "C:\\project",
            name: "Renamed",
            firstMessage: "private prompt",
            modified: "2026-01-01",
            messageCount: 1,
          },
          {
            id: "saved",
            path: "C:\\saved",
            cwd: "C:\\project",
            firstMessage: "Saved prompt",
            modified: "2026-01-01",
            messageCount: 1,
          },
        ],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
  };
  const names = sessionNames(discovery, conversation);
  expect(sessionReference(names, "active")).toBe("Current");
  expect(sessionReference(names, "background")).toBe("Untitled session");
  expect(sessionReference(names, "saved")).toBe("Saved prompt");
  expect(sessionReference(names, "missing")).toBe("Unavailable session");
  expect(discovery.directories[0]?.sessions[0]?.firstMessage).toBe("private prompt");
});

it("changes only recognizable references to the associated session", () => {
  expect(sessionMessage("Session a.b: Tool failed.", "a.b", "Project")).toBe(
    "Session Project: Tool failed.",
  );
  expect(sessionMessage("Failed. Session: a.b", "a.b", "Project")).toBe("Failed. Session: Project");
  expect(sessionMessage("Literal a.b in unrelated text", "a.b", "Project")).toBe(
    "Literal a.b in unrelated text",
  );
  expect(sessionMessage("Session other: Tool failed.", "a.b", "Project")).toBe(
    "Session other: Tool failed.",
  );
});
