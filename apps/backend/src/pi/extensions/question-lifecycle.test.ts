import { expect, it } from "bun:test";
import { createQuestionLifecycle, type AcceptedQuestion } from "./question-lifecycle";

const identity = { sessionId: "session", requestId: "request", toolCallId: "tool-call" };
const user = { kind: "user" } as const;
const form = {
  message: "Choose",
  requestedSchema: {
    fieldOrder: ["choice"],
    properties: { choice: { type: "string", enum: ["a"] } },
  },
};
const answer = {
  outcome: "answered",
  answers: { choice: { kind: "selected", value: "a" } },
} as const;

function failureOf(value: Promise<unknown>): Promise<unknown> {
  return value.then(
    () => {
      throw new Error("Expected rejection.");
    },
    (error: unknown) => error,
  );
}

it("settles once and returns the same outcome to an identical retry", async () => {
  const writing = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const records: unknown[] = [];
  const lifecycle = createQuestionLifecycle(async (record) => {
    records.push(record);
    entered.resolve();
    await writing.promise;
  });
  const completion = lifecycle.open(identity, form);
  const first = lifecycle.submit(identity, "submission", answer, user);
  await entered.promise;
  const retry = lifecycle.submit(identity, "submission", structuredClone(answer), user);
  const competing = lifecycle.submit(identity, "other-submission", answer, user);
  const interruption = lifecycle.interrupt(identity);
  expect(records).toHaveLength(1);
  writing.resolve();
  expect(await Promise.all([first, retry, competing, interruption])).toEqual([
    "accepted",
    "accepted",
    "settled",
    "settled",
  ]);
  expect(await completion).toEqual(answer);
  expect(records[0]).toMatchObject({
    ...identity,
    submissionId: "submission",
    form,
    response: answer,
    provenance: user,
  });
  expect(await lifecycle.submit(identity, "submission", answer, user)).toBe("accepted");
});

it("binds a submission to its request and exact answer", async () => {
  const lifecycle = createQuestionLifecycle(async () => {});
  const completion = lifecycle.open(identity, form);
  expect(
    await failureOf(
      lifecycle.submit(
        identity,
        "submission",
        {
          outcome: "answered",
          answers: { choice: { kind: "selected", value: "a", custom: "other" } },
        },
        user,
      ),
    ),
  ).toBeInstanceOf(Error);
  expect(await lifecycle.submit(identity, "submission", answer, user)).toBe("accepted");
  expect(await completion).toEqual(answer);
  expect(
    await failureOf(
      lifecycle.submit(
        identity,
        "submission",
        {
          outcome: "answered",
          answers: { choice: { kind: "custom", text: "other" } },
        },
        user,
      ),
    ),
  ).toBeInstanceOf(Error);
  expect(
    await failureOf(
      lifecycle.submit({ ...identity, sessionId: "other" }, "submission", answer, user),
    ),
  ).toBeInstanceOf(Error);
  expect(
    await failureOf(
      lifecycle.submit(identity, "submission", answer, { kind: "agent", sessionId: "agent" }),
    ),
  ).toBeInstanceOf(Error);
  expect(await lifecycle.submit({ ...identity, sessionId: "other" }, "another", answer, user)).toBe(
    "unknown",
  );
});

it("interrupts pending requests without accepting late submissions", async () => {
  let writes = 0;
  const lifecycle = createQuestionLifecycle(async () => {
    writes++;
  });
  const completion = lifecycle.open(identity, form);
  expect(await lifecycle.interrupt(identity)).toBe("interrupted");
  expect(await completion).toEqual({ outcome: "interrupted" });
  expect(await lifecycle.submit(identity, "submission", answer, user)).toBe("interrupted");
  expect(writes).toBe(0);
});

it("consumes agent authorization only for a new accepted attempt", async () => {
  let writes = 0;
  const lifecycle = createQuestionLifecycle(async () => {
    writes++;
  });
  const completion = lifecycle.open(identity, form);
  const agent = { kind: "agent", sessionId: "destination" } as const;
  expect(await failureOf(lifecycle.submit(identity, "submission", answer, agent))).toEqual(
    new Error("Agent response authorization is required."),
  );
  expect(
    await failureOf(
      lifecycle.submit(identity, "submission", answer, agent, () => {
        throw new Error("Authorization does not match.");
      }),
    ),
  ).toEqual(new Error("Authorization does not match."));
  expect(writes).toBe(0);
  let uses = 0;
  const authorize = () => {
    if (++uses !== 1) throw new Error("Authorization already used.");
  };
  expect(await lifecycle.submit(identity, "submission", answer, agent, authorize)).toBe("accepted");
  expect(await completion).toEqual(answer);
  expect(await lifecycle.submit(identity, "submission", answer, agent, authorize)).toBe("accepted");
  expect(uses).toBe(1);
  expect(writes).toBe(1);
});

it("reports a failed settlement and applies a waiting interruption", async () => {
  const writing = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const lifecycle = createQuestionLifecycle(async () => {
    entered.resolve();
    await writing.promise;
  });
  const completion = lifecycle.open(identity, form);
  const submission = lifecycle.submit(identity, "submission", answer, user);
  await entered.promise;
  const interruption = lifecycle.interrupt(identity);
  const submissionFailure = failureOf(submission);
  const interruptionFailure = failureOf(interruption);
  writing.reject(new Error("write failed"));
  expect(await submissionFailure).toEqual(new Error("write failed"));
  expect(await interruptionFailure).toEqual(new Error("write failed"));
  expect(await completion).toEqual({ outcome: "interrupted" });
  expect(await lifecycle.submit(identity, "submission", answer, user)).toBe("interrupted");
});

it("allows retry after a failed settlement without claiming acceptance", async () => {
  let writes = 0;
  const lifecycle = createQuestionLifecycle(async () => {
    writes++;
    if (writes === 1) throw new Error("write failed");
  });
  const completion = lifecycle.open(identity, form);
  expect(await failureOf(lifecycle.submit(identity, "submission", answer, user))).toEqual(
    new Error("write failed"),
  );
  expect(await lifecycle.submit(identity, "submission", answer, user)).toBe("accepted");
  expect(await completion).toEqual(answer);
  expect(writes).toBe(2);
});

it("restores accepted retry identity without reopening the question", async () => {
  let saved: AcceptedQuestion | undefined;
  const first = createQuestionLifecycle(async (record) => {
    saved = record;
  });
  const completion = first.open(identity, form);
  expect(await first.submit(identity, "submission", answer, user)).toBe("accepted");
  await completion;
  if (!saved) throw new Error("Expected an accepted response.");
  const reopened = createQuestionLifecycle(async () => {
    throw new Error("A retry must not persist another response.");
  });
  reopened.restore(saved);
  expect(await reopened.submit(identity, "submission", structuredClone(answer), user)).toBe(
    "accepted",
  );
  expect(await reopened.submit(identity, "other", answer, user)).toBe("settled");
  expect(
    await failureOf(reopened.submit(identity, "submission", { outcome: "declined" }, user)),
  ).toBeInstanceOf(Error);
  expect(
    await failureOf(
      reopened.submit({ ...identity, toolCallId: "other" }, "submission", answer, user),
    ),
  ).toBeInstanceOf(Error);
  expect(() => reopened.restore(saved!)).toThrow();
  expect(() => reopened.open(identity, form)).toThrow();
});
