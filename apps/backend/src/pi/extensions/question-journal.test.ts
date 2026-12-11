import { afterEach, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateQuestionForm, validateQuestionFormResponse } from "contracts";
import { createQuestionJournal } from "./question-journal";

const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "goldfinch-questions-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function record() {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: { properties: { choice: { type: "string", enum: ["a"] } } },
  });
  return {
    sessionId: "session",
    requestId: "request",
    toolCallId: "tool-call",
    submissionId: "submission",
    form,
    response: validateQuestionFormResponse(form, {
      outcome: "answered",
      answers: { choice: { kind: "selected", value: "a" } },
    }),
    provenance: { kind: "user" } as const,
  };
}

it("recovers accepted answers across journal instances and dismisses exact records", async () => {
  const root = await fixture();
  const accepted = record();
  expect(await createQuestionJournal(root).persist(accepted)).toEqual({});
  const reopened = createQuestionJournal(root);
  expect(await reopened.list()).toEqual({ records: [accepted], errors: [] });
  expect(await reopened.dismiss(accepted)).toBe("removed");
  expect(await reopened.dismiss(accepted)).toBe("unknown");
  expect(await reopened.list()).toEqual({ records: [], errors: [] });
});

it("does not replace a competing answer and permits an identical retry", async () => {
  const journal = createQuestionJournal(await fixture());
  const accepted = record();
  const competing = { ...accepted, submissionId: "other" };
  const outcomes = await Promise.allSettled([
    journal.persist(accepted),
    journal.persist(competing),
  ]);
  expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
  const saved = (await journal.list()).records[0]!;
  expect(await journal.persist(saved)).toEqual({});
  expect(await journal.list()).toEqual({ records: [saved], errors: [] });
});

it("reports corrupt or incomplete entries without hiding intact records", async () => {
  const root = await fixture();
  const journal = createQuestionJournal(root);
  const accepted = record();
  await journal.persist(accepted);
  const directory = join(root, "question-answers");
  await writeFile(join(directory, `${"0".repeat(64)}.json`), "not json");
  await writeFile(join(directory, ".partial.tmp"), "partial");
  const result = await journal.list();
  expect(result.records).toEqual([accepted]);
  expect(result.errors).toHaveLength(2);
});

it("surfaces storage failures rather than accepting an answer", async () => {
  const root = await fixture();
  const blocked = join(root, "blocked");
  await writeFile(blocked, "file");
  const journal = createQuestionJournal(blocked);
  const failure: unknown = await journal.persist(record()).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
});

it("does not journal interruptions as accepted answers", async () => {
  const journal = createQuestionJournal(await fixture());
  const failure: unknown = await journal
    .persist({ ...record(), response: { outcome: "interrupted" } })
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect(String(failure)).toContain("not an accepted answer");
  expect((await journal.list()).records).toEqual([]);
});
