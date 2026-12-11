import { afterEach, expect, it } from "bun:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { validateConversationEvent, validateQuestionFormRequest } from "contracts";
import { createEditorActions } from "../../extensions/editor-actions";
import { createInputRequests } from "../../extensions/input";
import { cleanupFixtures, fixture } from "../../test-fixture";
import { createQueueRecalls } from "../messaging/queue/queue-recall";
import { createConversationRuntime } from "./conversation-runtime";
import { conversationSnapshot } from "./conversation-snapshot";
import { conversationStatus } from "./conversation-status";
import { sessionBusy } from "./quit-session";

afterEach(cleanupFixtures);

it("includes pending question forms in session snapshots and activity", async () => {
  const { cwd } = await fixture();
  const manager = SessionManager.inMemory(cwd);
  const id = manager.getSessionId();
  const record = createConversationRuntime(
    manager,
    createInputRequests(id, () => {}),
    () => {},
    false,
  );
  record.status = "ready";
  const question = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: id,
    toolCallId: "tool",
    form: { message: "Choose", requestedSchema: { fieldOrder: [], properties: {} } },
  });
  record.questions = { pending: () => [question], interruptAll: async () => {} };
  const retained = new Map([[id, record]]);
  const recalls = createQueueRecalls(
    () => {
      throw new Error("No queue expected.");
    },
    () => {},
  );
  const actions = createEditorActions(
    () => undefined,
    () => {},
  );
  const foreground = conversationSnapshot(record, retained, recalls, actions);
  expect(foreground.session?.questions).toEqual([question]);
  expect(foreground.session?.canSend).toBe(false);
  expect(conversationStatus(record).activity).toBe("waiting");
  expect(sessionBusy(record)).toBe(true);
  expect(validateConversationEvent(foreground)).toEqual(foreground);
  const background = conversationSnapshot(undefined, retained, recalls, actions);
  expect(background.background?.[0]).toMatchObject({ waiting: true, questions: [question] });
  expect(validateConversationEvent(background)).toEqual(background);
});
