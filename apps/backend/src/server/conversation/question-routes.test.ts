import { afterEach, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateQuestionForm } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { createQuestionJournal } from "../../pi/extensions/question-journal";
import { createQuestionRequests } from "../../pi/extensions/question-requests";
import { conversationRoutes } from "./conversation-routes";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("returns the persisted question outcome and permits an identical retry", async () => {
  const root = await mkdtemp(join(tmpdir(), "goldfinch-question-route-"));
  roots.push(root);
  const journal = createQuestionJournal(root);
  const failures: Error[] = [];
  const requests = createQuestionRequests(journal, (error) => failures.push(error));
  const conversation = createConversation(
    () => {},
    (error) => failures.push(error),
    undefined,
    undefined,
    requests,
  );
  const routes = conversationRoutes(conversation, (error) => failures.push(error));
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: { properties: { enabled: { type: "boolean" } } },
  });
  const ready = Promise.withResolvers<void>();
  const result = requests.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const request = requests.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  const submission = {
    sessionId: "session",
    id: request.id,
    submissionId: "submission",
    response: {
      outcome: "answered" as const,
      answers: { enabled: { kind: "value" as const, value: false } },
    },
  };
  const post = (body: unknown) =>
    routes.request("/question-response", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const accepted = await post(submission);
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ status: "accepted" });
  expect((await result).response).toEqual(submission.response);
  expect((await journal.list()).records[0]).toMatchObject({
    requestId: request.id,
    toolCallId: "tool-call",
    response: submission.response,
  });
  expect(await (await post(submission)).json()).toEqual({ status: "accepted" });
  expect((await post({ ...submission, response: { outcome: "declined" } })).status).toBe(409);
  expect((await post({ ...submission, submissionId: "" })).status).toBe(400);
  expect(failures).toHaveLength(1);
  await conversation.close();
});
