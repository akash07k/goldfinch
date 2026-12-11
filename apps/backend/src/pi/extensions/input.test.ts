import { describe, expect, it } from "bun:test";
import {
  validateConversationEvent,
  validateInputRequest,
  validateInputResponse,
  validateOpenConversation,
} from "contracts";
import { createInputRequests } from "./input";

describe("Pi input requests", () => {
  it("preserves pending requests for reconnect and validates their responses", async () => {
    let changes = 0;
    const requests = createInputRequests("session-1", () => changes++);
    const answer = requests.ask({ method: "select", title: "Choose", options: ["a", "b"] });
    const [pending] = requests.pending();
    if (!pending) throw new Error("Missing input request");
    expect(pending).toMatchObject({
      sessionId: "session-1",
      method: "select",
      title: "Choose",
      options: ["a", "b"],
    });

    expect(() => requests.respond("other-session", pending.id, "a")).toThrow();
    expect(() => requests.respond("session-1", pending.id, "c")).toThrow();
    expect(() =>
      validateInputResponse({
        sessionId: "session-1",
        id: pending.id,
        value: { answers: [{ selected: [], custom: "a", comment: "", skipped: false }] },
      }),
    ).toThrow();
    expect(requests.pending()).toEqual([pending]);
    requests.respond("session-1", pending.id, "a");
    expect(await answer).toBe("a");
    expect(requests.pending()).toEqual([]);
    expect(() => requests.respond("session-1", pending.id, "a")).toThrow();
    expect(changes).toBe(2);
  });

  it("distinguishes a trust denial from cancellation", async () => {
    const requests = createInputRequests("session-1", () => {});
    const denied = requests.ask({ method: "project-trust", title: "Trust folder?" });
    requests.respond("session-1", requests.pending()[0]!.id, false);
    expect(await denied).toBe(false);
    const canceled = requests.ask({ method: "project-trust", title: "Trust folder?" });
    requests.respond("session-1", requests.pending()[0]!.id, null);
    expect(await canceled).toBeUndefined();
  });

  it("accepts only offered trust choices and preserves cancellation", async () => {
    const requests = createInputRequests("session-1", () => {});
    const answer = requests.ask({ method: "project-trust", title: "Trust?", parent: "C:\\parent" });
    const id = requests.pending()[0]!.id;
    expect(() => requests.respond("session-1", id, "unexpected")).toThrow();
    requests.respond("session-1", id, "trust-parent");
    expect(await answer).toBe("trust-parent");
    const rootAnswer = requests.ask({ method: "project-trust", title: "Trust?" });
    const rootId = requests.pending()[0]!.id;
    expect(() => requests.respond("session-1", rootId, "trust-parent")).toThrow();
    requests.respond("session-1", rootId, "deny-session");
    expect(await rootAnswer).toBe("deny-session");
  });

  it("cancels aborted and timed-out dialogs without accepting stale responses", async () => {
    const requests = createInputRequests("session-1", () => {});
    const controller = new AbortController();
    const aborted = requests.ask(
      { method: "input", title: "Input" },
      { signal: controller.signal },
    );
    const id = requests.pending()[0]!.id;
    controller.abort();
    expect(await aborted).toBeUndefined();
    expect(() => requests.respond("session-1", id, "late")).toThrow();
    const timed = requests.ask(
      { method: "confirm", title: "Confirm", message: "Proceed?" },
      {
        timeout: 1,
      },
    );
    expect(await timed).toBeUndefined();
    expect(requests.pending()).toEqual([]);
  });

  it("cancels all outstanding requests on shutdown", async () => {
    const requests = createInputRequests("session-1", () => {});
    const first = requests.ask({ method: "input", title: "Input" });
    const second = requests.ask({ method: "editor", title: "Edit" });
    requests.close();
    expect(await Promise.all([first, second])).toEqual([undefined, undefined]);
    expect(requests.pending()).toEqual([]);
    expect(await requests.ask({ method: "editor", title: "After shutdown" })).toBeUndefined();
    expect(requests.pending()).toEqual([]);
  });
});

describe("conversation contracts", () => {
  it("rejects malformed input responses, selections and events", () => {
    expect(() =>
      validateInputRequest({
        sessionId: "s",
        id: "q",
        title: "Choose",
        method: "question",
        questions: [{ kind: "text", question: "Why?" }],
      }),
    ).toThrow();
    expect(() =>
      validateInputRequest({
        sessionId: "s",
        id: "i",
        method: "input",
        title: "Sign in",
        mcpAuthorizationUrl: "javascript:alert(1)",
      }),
    ).toThrow();
    expect(() => validateInputResponse({ sessionId: "s", id: "i", value: 42 })).toThrow();
    expect(() => validateOpenConversation({ cwd: "", sessionFile: "history" })).toThrow();
    expect(() =>
      validateConversationEvent({ type: "conversation-event", sessionId: "s" }),
    ).toThrow();
    expect(validateConversationEvent({ type: "conversation-state", session: null })).toEqual({
      type: "conversation-state",
      session: null,
    });
  });
});
