import { afterEach, expect, it } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateQuestionForm } from "contracts";
import { createConversation } from "../../pi/conversation/conversation";
import { createQuestionJournal } from "../../pi/extensions/question-journal";
import { createQuestionRequests } from "../../pi/extensions/question-requests";
import { testTempRoot } from "../../test-support/temp";
import { conversationRoutes } from "./conversation-routes";

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("returns the persisted question outcome and permits an identical retry", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-question-route-"));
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
    requestedSchema: { fieldOrder: ["enabled"], properties: { enabled: { type: "boolean" } } },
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
  try {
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
  } finally {
    await conversation.close();
  }
});

it("lists and explicitly dismisses saved answers, including unavailable sessions", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-question-route-"));
  roots.push(root);
  const journal = createQuestionJournal(root);
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: { fieldOrder: ["enabled"], properties: { enabled: { type: "boolean" } } },
  });
  const record = {
    sessionId: "unavailable-session",
    requestId: "request",
    toolCallId: "tool-call",
    submissionId: "submission",
    form,
    response: {
      outcome: "answered" as const,
      answers: { enabled: { kind: "value" as const, value: false } },
    },
    provenance: { kind: "user" as const },
  };
  await journal.persist(record);
  await mkdir(join(root, "question-answers"), { recursive: true });
  await writeFile(join(root, "question-answers", `${"0".repeat(64)}.json`), "invalid");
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
  const post = (body: unknown) =>
    routes.request("/question-recovery-dismiss", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    expect(await (await routes.request("/question-recovery")).json()).toEqual({
      records: [record],
      unreadable: 1,
    });
    expect((await post({ ...record, toolCallId: "another-call" })).status).toBe(409);
    expect(await (await routes.request("/question-recovery")).json()).toEqual({
      records: [record],
      unreadable: 1,
    });
    expect(await (await post(record)).json()).toEqual({ status: "removed" });
    expect(await (await post(record)).json()).toEqual({ status: "unknown" });
    expect((await post({ ...record, submissionId: "" })).status).toBe(400);
    expect(
      await requests.submit(
        {
          sessionId: record.sessionId,
          id: record.requestId,
          submissionId: record.submissionId,
          response: record.response,
        },
        record.provenance,
      ),
    ).toEqual({ status: "accepted" });
    expect(failures.length).toBeGreaterThan(0);
  } finally {
    await conversation.close();
  }
});
