import { afterEach, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { validateQuestionForm } from "contracts";
import { testTempRoot } from "../../test-support/temp";
import { within } from "../../test-support/wait";
import { createQuestionJournal } from "./question-journal";
import { createQuestionRequests } from "./question-requests";

const roots: string[] = [];
const form = validateQuestionForm({
  message: "Choose",
  requestedSchema: {
    fieldOrder: ["choice"],
    properties: { choice: { type: "string", enum: ["a"] } },
  },
});
const response = {
  outcome: "answered" as const,
  answers: { choice: { kind: "selected" as const, value: "a" } },
};
const user = { kind: "user" } as const;

function failureOf(value: Promise<unknown>): Promise<unknown> {
  return value.then(
    () => {
      throw new Error("Expected rejection.");
    },
    (error: unknown) => error,
  );
}

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-question-requests-"));
  roots.push(root);
  return createQuestionJournal(root);
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("preserves accepted answers and bound retry identity across restart", async () => {
  const journal = await fixture();
  const service = createQuestionRequests(journal, (error) => {
    throw error;
  });

  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  const submission = {
    sessionId: request.sessionId,
    id: request.id,
    submissionId: "submission",
    response,
  };
  expect(await service.submit(submission, user)).toEqual({ status: "accepted" });
  expect(await completion).toEqual({
    requestId: request.id,
    toolCallId: "tool-call",
    response,
    submissionId: "submission",
    provenance: user,
  });
  expect(service.pending("session")).toEqual([]);
  expect((await journal.list()).records[0]).toMatchObject({
    sessionId: "session",
    requestId: request.id,
    toolCallId: "tool-call",
    submissionId: "submission",
    response,
  });
  const reopened = createQuestionRequests(journal, (error) => {
    throw error;
  });
  expect(await reopened.submit(submission, user)).toEqual({ status: "accepted" });
  expect(await reopened.submit({ ...submission, submissionId: "other" }, user)).toEqual({
    status: "settled",
  });
  expect(
    await failureOf(reopened.submit({ ...submission, response: { outcome: "declined" } }, user)),
  ).toBeInstanceOf(Error);
  expect(
    await failureOf(reopened.submit({ ...submission, sessionId: "other" }, user)),
  ).toBeInstanceOf(Error);
});

it("signals persisted and dismissed answers without changing settlement on notification errors", async () => {
  const journal = await fixture();
  const errors: Error[] = [];
  let changes = 0;
  const service = createQuestionRequests(
    journal,
    (error) => errors.push(error),
    () => {
      changes++;
      if (changes === 1) throw new Error("Cannot notify listeners.");
    },
  );
  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool", form, ready.resolve);
  await ready.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  const submission = {
    sessionId: request.sessionId,
    id: request.id,
    submissionId: "submission",
    response,
  };
  expect(await service.submit(submission, user)).toEqual({ status: "accepted" });
  await completion;
  expect(errors).toEqual([new Error("Cannot notify listeners.")]);
  const record = (await journal.list()).records[0];
  if (!record) throw new Error("Missing persisted answer.");
  expect(await service.dismissRecovery(record)).toEqual({ status: "removed" });
  expect(changes).toBe(2);
  expect(await service.dismissRecovery(record)).toEqual({ status: "unknown" });
  expect(changes).toBe(2);
});

it("recovers an acknowledged answer after the submitting process exits", async () => {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-question-process-"));
  roots.push(root);
  const child = Bun.spawn({
    cmd: [
      process.execPath,
      "-e",
      [
        "const { createQuestionJournal } = await import(process.argv[2]);",
        "const { createQuestionRequests } = await import(process.argv[3]);",
        "const service = createQuestionRequests(createQuestionJournal(process.argv[1]), console.error);",
        "const ready = Promise.withResolvers();",
        'const form = { message: "Choose", requestedSchema: { fieldOrder: [], properties: {} } };',
        'const completion = service.ask("session", "tool-call", form, ready.resolve);',
        "await ready.promise;",
        'const request = service.pending("session")[0];',
        'const submission = { sessionId: "session", id: request.id, submissionId: "submission", response: { outcome: "answered", answers: {} } };',
        'const result = await service.submit(submission, { kind: "user" });',
        'if (result.status !== "accepted") throw new Error("Answer was not accepted.");',
        "await completion;",
        "await new Promise((resolve) => process.stdout.write(JSON.stringify(submission), resolve));",
        "process.exit(17);",
      ].join(" "),
      root,
      pathToFileURL(join(import.meta.dir, "question-journal.ts")).href,
      pathToFileURL(join(import.meta.dir, "question-requests.ts")).href,
    ],
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  try {
    const [output, stderr, exitCode] = await within(
      Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]),
      "the submitting process to exit",
    );
    expect({ exitCode, stderr }).toEqual({ exitCode: 17, stderr: "" });
    const submission: unknown = JSON.parse(output);
    const reopened = createQuestionRequests(createQuestionJournal(root), (error) => {
      throw error;
    });
    expect(await reopened.submit(submission, user)).toEqual({ status: "accepted" });
    expect((await reopened.recovery()).records).toHaveLength(1);
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
  }
});

it("can retry recovery after a journal read failure", async () => {
  const journal = await fixture();
  let first = true;
  const service = createQuestionRequests(
    {
      ...journal,
      async list() {
        if (first) {
          first = false;
          throw new Error("Cannot read journal.");
        }
        return journal.list();
      },
    },
    () => {},
  );
  expect(await failureOf(service.recovery())).toBeInstanceOf(Error);
  expect(await service.recovery()).toEqual({ records: [], unreadable: 0 });
});

it("waits for settlement before resolving a competing interruption", async () => {
  const journal = await fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const service = createQuestionRequests(
    {
      ...journal,
      async persist(record) {
        entered.resolve();
        await release.promise;
        return journal.persist(record);
      },
    },
    (error) => {
      throw error;
    },
  );
  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  const submission = service.submit(
    { sessionId: "session", id: request.id, submissionId: "submission", response },
    user,
  );
  await entered.promise;
  const interruption = service.interrupt("session", request.id);
  release.resolve();
  expect(await submission).toEqual({ status: "accepted" });
  expect(await interruption).toBe("settled");
  expect((await completion).response).toEqual(response);
});

it("does not open a question after its session stops while storage initializes", async () => {
  const journal = await fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const service = createQuestionRequests(
    {
      ...journal,
      async list() {
        entered.resolve();
        await release.promise;
        return journal.list();
      },
    },
    (error) => {
      throw error;
    },
  );
  let allowed = true;
  const completion = service.ask(
    "session",
    "tool-call",
    form,
    () => {
      throw new Error("An interrupted question should not be published.");
    },
    undefined,
    () => allowed,
  );
  await entered.promise;
  allowed = false;
  await service.interruptSession("session");
  release.resolve();
  expect((await completion).response).toEqual({ outcome: "interrupted" });
  expect(service.pending("session")).toEqual([]);
});

it("waits for settling answers when interrupting one session", async () => {
  const journal = await fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const service = createQuestionRequests(
    {
      ...journal,
      async persist(record) {
        entered.resolve();
        await release.promise;
        return journal.persist(record);
      },
    },
    (error) => {
      throw error;
    },
  );
  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const otherReady = Promise.withResolvers<void>();
  const other = service.ask("other", "other-tool", form, otherReady.resolve);
  await otherReady.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  const submission = service.submit(
    { sessionId: "session", id: request.id, submissionId: "submission", response },
    user,
  );
  await entered.promise;
  let stopped = false;
  const interruption = service.interruptSession("session").then(() => {
    stopped = true;
  });
  await Bun.sleep(0);
  expect(stopped).toBe(false);
  release.resolve();
  expect(await submission).toEqual({ status: "accepted" });
  await interruption;
  expect((await completion).response).toEqual(response);
  expect(service.pending("other")).toHaveLength(1);
  await service.interruptSession("other");
  expect((await other).response).toEqual({ outcome: "interrupted" });
});

it("reports a failed settlement to a competing session interruption", async () => {
  const journal = await fixture();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const service = createQuestionRequests(
    {
      ...journal,
      async persist() {
        entered.resolve();
        await release.promise;
        throw new Error("Cannot write answer.");
      },
    },
    (error) => {
      throw error;
    },
  );
  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  const submission = failureOf(
    service.submit(
      { sessionId: "session", id: request.id, submissionId: "submission", response },
      user,
    ),
  );
  await entered.promise;
  const interruption = failureOf(service.interruptSession("session"));
  release.resolve();
  expect(await submission).toEqual(new Error("Cannot write answer."));
  expect(await interruption).toEqual(new Error("Cannot write answer."));
  expect((await completion).response).toEqual({ outcome: "interrupted" });
});

it("keeps failed settlements pending and rejects late responses after interruption", async () => {
  const journal = await fixture();
  const service = createQuestionRequests(
    {
      ...journal,
      async persist() {
        throw new Error("Cannot write answer.");
      },
    },
    (error) => {
      throw error;
    },
  );
  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  const submission = { sessionId: "session", id: request.id, submissionId: "submission", response };
  expect(await failureOf(service.submit(submission, user))).toEqual(
    new Error("Cannot write answer."),
  );
  expect(service.pending("session")).toHaveLength(1);
  expect(await service.interrupt("session", request.id)).toBe("interrupted");
  expect((await completion).response).toEqual({ outcome: "interrupted" });
  expect(await service.submit(submission, user)).toEqual({ status: "interrupted" });
  expect((await journal.list()).records).toEqual([]);
});

it("reconciles an answer published by another writer", async () => {
  const journal = await fixture();
  const service = createQuestionRequests(journal, (error) => {
    throw error;
  });
  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  await journal.persist({
    sessionId: "session",
    requestId: request.id,
    toolCallId: "tool-call",
    submissionId: "winner",
    form,
    response,
    provenance: user,
  });
  const losing = {
    sessionId: "session",
    id: request.id,
    submissionId: "other",
    response: { outcome: "declined" as const },
  };
  expect(await service.submit(losing, user)).toEqual({ status: "settled" });
  expect((await completion).response).toEqual(response);
  expect(await service.submit({ ...losing, submissionId: "winner", response }, user)).toEqual({
    status: "accepted",
  });
});

it("interrupts a pending request when a stored identity conflicts with its tool call", async () => {
  const journal = await fixture();
  const service = createQuestionRequests(journal, (error) => {
    throw error;
  });
  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  await journal.persist({
    sessionId: "session",
    requestId: request.id,
    toolCallId: "other-tool-call",
    submissionId: "winner",
    form,
    response,
    provenance: user,
  });
  const submission = {
    sessionId: "session",
    id: request.id,
    submissionId: "other",
    response,
  };
  expect(await failureOf(service.submit(submission, user))).toBeInstanceOf(Error);
  expect((await completion).response).toEqual({ outcome: "interrupted" });
  expect(await service.submit(submission, user)).toEqual({ status: "interrupted" });
});

it("reports cleanup failures without rejecting an already published answer", async () => {
  const journal = await fixture();
  const warnings: Error[] = [];
  const service = createQuestionRequests(
    {
      ...journal,
      async persist(record) {
        await journal.persist(record);
        return { cleanupError: new Error("Cannot clean up journal entry.") };
      },
    },
    (error) => warnings.push(error),
  );
  const ready = Promise.withResolvers<void>();
  const completion = service.ask("session", "tool-call", form, ready.resolve);
  await ready.promise;
  const request = service.pending("session")[0];
  if (!request) throw new Error("Expected a pending question.");
  expect(
    await service.submit(
      { sessionId: "session", id: request.id, submissionId: "submission", response },
      user,
    ),
  ).toEqual({ status: "accepted" });
  expect((await completion).response).toEqual(response);
  expect(warnings).toEqual([new Error("Cannot clean up journal entry.")]);
  expect((await journal.list()).records).toHaveLength(1);
});
