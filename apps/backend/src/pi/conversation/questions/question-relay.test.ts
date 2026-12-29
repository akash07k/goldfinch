import { afterEach, expect, it } from "bun:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { validateQuestionForm } from "contracts";
import { testTempRoot } from "../../../test-support/temp";
import { createInputRequests } from "../../extensions/input";
import { createQuestionJournal } from "../../extensions/question-journal";
import { createQuestionRequests } from "../../extensions/question-requests";
import { createConversationRuntime } from "../lifecycle/conversation-runtime";
import { createQuestionRelay } from "./question-relay";

const roots: string[] = [];
const form = validateQuestionForm({
  message: "Choose",
  context: "Form context\nSecond line",
  requestedSchema: {
    fieldOrder: ["choice"],
    properties: { choice: { type: "string", enum: ["a"], context: "Field context" } },
  },
});
const response = {
  outcome: "answered" as const,
  answers: { choice: { kind: "selected" as const, value: "a" } },
};

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(
  wrapJournal: (
    journal: ReturnType<typeof createQuestionJournal>,
  ) => ReturnType<typeof createQuestionJournal> = (journal) => journal,
) {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-relay-"));
  roots.push(root);
  const questions = createQuestionRequests(wrapJournal(createQuestionJournal(root)), (error) => {
    throw error;
  });
  const sessions = new Map<string, ReturnType<typeof createConversationRuntime>>();
  function addSession() {
    const manager = SessionManager.inMemory(root);
    const id = manager.getSessionId();
    const inputs = createInputRequests(id, () => {});
    sessions.set(
      id,
      createConversationRuntime(manager, inputs, () => {}, false),
    );
    return { id, inputs };
  }
  const source = addSession();
  const destination = addSession();
  const other = addSession();
  const ready = Promise.withResolvers<void>();
  const completion = questions.ask(source.id, "tool-call", form, ready.resolve);
  await ready.promise;
  const question = questions.pending(source.id)[0]!;
  const relay = createQuestionRelay(questions, sessions, () => true);
  function decide(value: boolean | null) {
    const pending = destination.inputs.pending()[0];
    if (!pending) throw new Error("Expected an approval request.");
    destination.inputs.respond(destination.id, pending.id, value);
    return pending;
  }
  return { questions, sessions, source, destination, other, question, completion, relay, decide };
}

it("requires approval before exposing the original question", async () => {
  const f = await fixture();
  expect(f.relay.list(f.destination.id)).toEqual([
    { sessionId: f.source.id, requestId: f.question.id },
  ]);
  const rejected = f.relay.open(f.destination.id, f.source.id, f.question.id);
  const prompt = f.decide(false);
  expect(prompt.method).toBe("confirm");
  if (prompt.method === "confirm") {
    expect(prompt.message).toContain(f.source.id);
    expect(prompt.message).toContain(f.destination.id);
    expect(prompt.message).toContain("Question: Choose");
    expect(prompt.message).toContain("Question context: Form context\n    Second line");
    expect(prompt.message).toContain("Field context: Field context");
    expect(prompt.message).toContain("Choices:\n- a");
    expect(prompt.message).not.toContain("{");
  }
  expect(await rejected).toEqual({ status: "declined" });
  expect(f.questions.pending(f.source.id)).toEqual([f.question]);
  await f.questions.interruptSession(f.source.id);
  await f.completion;
});

it("separately authorizes the exact answer and permits an identical retry", async () => {
  const f = await fixture();
  const opening = f.relay.open(f.destination.id, f.source.id, f.question.id);
  f.decide(true);
  const opened = await opening;
  if (opened.status !== "approved") throw new Error("Expected an approved relay.");
  expect(opened.question).toEqual(f.question);
  const submission = {
    sessionId: f.source.id,
    id: f.question.id,
    submissionId: "submission",
    response,
  };
  const mismatched = await f.relay.answer(f.other.id, opened.relayId, submission).then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(mismatched).toBeInstanceOf(Error);
  const refused = f.relay.answer(f.destination.id, opened.relayId, submission);
  const prompt = f.decide(false);
  if (prompt.method !== "confirm") throw new Error("Expected an answer confirmation.");
  expect(prompt.message).toContain("Question context: Form context\n    Second line");
  expect(prompt.message).toContain("Field context: Field context");
  expect(prompt.message).toContain("Answer: a");
  expect(await refused).toEqual({ status: "declined" });
  expect(f.questions.pending(f.source.id)).toHaveLength(1);
  const answer = f.relay.answer(f.destination.id, opened.relayId, submission);
  f.decide(true);
  expect(await answer).toEqual({ status: "accepted" });
  expect(await f.completion).toMatchObject({
    response,
    provenance: { kind: "agent", sessionId: f.destination.id },
  });
  expect(await f.relay.answer(f.destination.id, opened.relayId, submission)).toEqual({
    status: "accepted",
  });
  const changed = await f.relay
    .answer(f.destination.id, opened.relayId, {
      ...submission,
      response: { outcome: "declined" },
    })
    .then(
      () => undefined,
      (error: unknown) => error,
    );
  expect(changed).toBeInstanceOf(Error);
});

it("invalidates an approval when the source question is interrupted", async () => {
  const f = await fixture();
  const opening = f.relay.open(f.destination.id, f.source.id, f.question.id);
  expect(f.destination.inputs.pending()).toHaveLength(1);
  await f.questions.interruptSession(f.source.id);
  expect(await opening).toEqual({ status: "interrupted" });
  expect(f.destination.inputs.pending()).toEqual([]);
  expect((await f.completion).response).toEqual({ outcome: "interrupted" });
});

it("does not submit an agent answer after a direct answer wins", async () => {
  const f = await fixture();
  const opening = f.relay.open(f.destination.id, f.source.id, f.question.id);
  f.decide(true);
  const opened = await opening;
  if (opened.status !== "approved") throw new Error("Expected an approved relay.");
  const submission = {
    sessionId: f.source.id,
    id: f.question.id,
    submissionId: "agent-submission",
    response,
  };
  const answer = f.relay.answer(f.destination.id, opened.relayId, submission);
  expect(f.destination.inputs.pending()).toHaveLength(1);
  expect(
    await f.questions.submit(
      { ...submission, submissionId: "user-submission", response: { outcome: "declined" } },
      { kind: "user" },
    ),
  ).toEqual({ status: "accepted" });
  expect(await answer).toEqual({ status: "settled" });
  expect((await f.completion).response).toEqual({ outcome: "declined" });
  expect(await f.relay.answer(f.destination.id, opened.relayId, submission)).toEqual({
    status: "settled",
  });
});

it("does not use an approval after the requesting tool is interrupted", async () => {
  const f = await fixture();
  const relaySignal = new AbortController();
  const opening = f.relay.open(f.destination.id, f.source.id, f.question.id, relaySignal.signal);
  f.decide(true);
  relaySignal.abort();
  expect(await opening).toEqual({ status: "interrupted" });

  const retry = f.relay.open(f.destination.id, f.source.id, f.question.id);
  f.decide(true);
  const opened = await retry;
  if (opened.status !== "approved") throw new Error("Expected an approved relay.");
  const answerSignal = new AbortController();
  const answer = f.relay.answer(
    f.destination.id,
    opened.relayId,
    {
      sessionId: f.source.id,
      id: f.question.id,
      submissionId: "submission",
      response,
    },
    answerSignal.signal,
  );
  f.decide(true);
  answerSignal.abort();
  expect(await answer).toEqual({ status: "interrupted" });
  expect(f.questions.pending(f.source.id)).toHaveLength(1);
  await f.questions.interruptSession(f.source.id);
  await f.completion;
});

it("invalidates approval when a session is replaced", async () => {
  const f = await fixture();
  const opening = f.relay.open(f.destination.id, f.source.id, f.question.id);
  const original = f.sessions.get(f.source.id);
  if (!original) throw new Error("Missing source session.");
  f.sessions.set(
    f.source.id,
    createConversationRuntime(original.manager, original.inputs, () => {}, false),
  );
  f.decide(true);
  const failure = await opening.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  expect(String(failure)).toContain("The relay session changed.");
  expect(f.questions.pending(f.source.id)).toHaveLength(1);
  await f.questions.interruptSession(f.source.id);
  await f.completion;
});

it("reports destination closure while awaiting approval", async () => {
  const f = await fixture();
  const opening = f.relay.open(f.destination.id, f.source.id, f.question.id);
  const destination = f.sessions.get(f.destination.id);
  if (!destination) throw new Error("Missing destination session.");
  destination.stopping = true;
  destination.inputs.close();
  expect(await opening).toEqual({ status: "session-closed" });
  expect(f.questions.pending(f.source.id)).toHaveLength(1);
  await f.questions.interruptSession(f.source.id);
  await f.completion;
});

it("retains a relay when a competing settlement fails", async () => {
  const entered = Promise.withResolvers<void>();
  const writing = Promise.withResolvers<void>();
  let attempts = 0;
  const f = await fixture((journal) => ({
    ...journal,
    async persist(record) {
      if (++attempts === 1) {
        entered.resolve();
        await writing.promise;
      }
      return journal.persist(record);
    },
  }));
  const opening = f.relay.open(f.destination.id, f.source.id, f.question.id);
  f.decide(true);
  const opened = await opening;
  if (opened.status !== "approved") throw new Error("Expected an approved relay.");
  const submission = {
    sessionId: f.source.id,
    id: f.question.id,
    submissionId: "agent-submission",
    response,
  };
  const competing = f.questions
    .submit({ ...submission, submissionId: "user-submission" }, { kind: "user" })
    .catch((error: unknown) => error);
  await entered.promise;
  expect(await f.relay.answer(f.destination.id, opened.relayId, submission)).toEqual({
    status: "settling",
  });
  writing.reject(new Error("Cannot save answer."));
  expect(await competing).toEqual(new Error("Cannot save answer."));
  const answer = f.relay.answer(f.destination.id, opened.relayId, submission);
  f.decide(true);
  expect(await answer).toEqual({ status: "accepted" });
  await f.completion;
});
