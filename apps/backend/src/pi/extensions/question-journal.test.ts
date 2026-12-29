import { afterEach, expect, it } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateQuestionForm, validateQuestionFormResponse } from "contracts";
import { testTempRoot } from "../../test-support/temp";
import { readTextUntil } from "../../test-support/streams";
import { within } from "../../test-support/wait";
import { createQuestionJournal } from "./question-journal";

const roots: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-questions-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function record() {
  const form = validateQuestionForm({
    message: "Choose",
    requestedSchema: {
      fieldOrder: ["choice"],
      properties: { choice: { type: "string", enum: ["a"] } },
    },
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

it("recovers form and field context with an accepted answer", async () => {
  const root = await fixture();
  const original = record();
  const accepted = {
    ...original,
    form: {
      ...original.form,
      context: "Form context",
      requestedSchema: {
        ...original.form.requestedSchema,
        properties: {
          ...original.form.requestedSchema.properties,
          choice: { ...original.form.requestedSchema.properties.choice!, context: "Field context" },
        },
      },
    },
  };
  await createQuestionJournal(root).persist(accepted);
  expect(await createQuestionJournal(root).list()).toEqual({ records: [accepted], errors: [] });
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

it("serializes dismissal with another journal operation", async () => {
  const root = await fixture();
  const journal = createQuestionJournal(root);
  const accepted = record();
  await journal.persist(accepted);
  const lock = new Database(join(root, "question-journal-lock.sqlite"));
  lock.exec("BEGIN IMMEDIATE");
  let completed = false;
  const dismissal = journal.dismiss(accepted);
  void dismissal.then(
    () => {
      completed = true;
    },
    () => {
      completed = true;
    },
  );
  try {
    await Bun.sleep(75);
    expect(completed).toBe(false);
  } finally {
    lock.exec("ROLLBACK");
    lock.close();
  }
  expect(await dismissal).toBe("removed");
});

it("does not dismiss a replacement published while dismissal waits", async () => {
  const root = await fixture();
  const journal = createQuestionJournal(root);
  const accepted = record();
  const replacement = { ...accepted, submissionId: "replacement" };
  await journal.persist(accepted);
  const name = createHash("sha256")
    .update(JSON.stringify([accepted.sessionId, accepted.requestId]))
    .digest("hex");
  const path = join(root, "question-answers", `${name}.json`);
  const lock = new Database(join(root, "question-journal-lock.sqlite"));
  lock.exec("BEGIN IMMEDIATE");
  const dismissal = journal.dismiss(accepted);
  const result = dismissal.catch((error: unknown) => error);
  try {
    await Bun.sleep(75);
    await unlink(path);
    await writeFile(path, JSON.stringify(replacement));
  } finally {
    lock.exec("ROLLBACK");
    lock.close();
  }
  expect(String(await result)).toContain("Question journal record changed.");
  expect(await journal.list()).toEqual({ records: [replacement], errors: [] });
});

it("releases the journal lock when another process exits", async () => {
  const root = await fixture();
  const journal = createQuestionJournal(root);
  const child = Bun.spawn({
    cmd: [
      process.execPath,
      "-e",
      [
        'import { Database } from "bun:sqlite";',
        "const db = new Database(process.argv[1]);",
        'db.exec("BEGIN IMMEDIATE");',
        "process.stdout.write(db.filename);",
        'process.stdin.once("data", () => { if (db.filename) process.exit(17); });',
      ].join(" "),
      join(root, "question-journal-lock.sqlite"),
    ],
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  let released = false;
  try {
    const lockPath = join(root, "question-journal-lock.sqlite");
    const ready = await within(
      readTextUntil(child.stdout.getReader(), lockPath),
      "the child to lock the journal",
    );
    expect(ready).toBe(lockPath);
    expect(child.exitCode).toBeNull();
    const probe = new Database(join(root, "question-journal-lock.sqlite"));
    try {
      expect(() => probe.exec("BEGIN IMMEDIATE")).toThrow();
    } finally {
      probe.close();
    }
    let completed = false;
    const persistence = journal.persist(record());
    void persistence.then(
      () => {
        completed = true;
      },
      () => {
        completed = true;
      },
    );
    await Bun.sleep(75);
    expect(child.exitCode).toBeNull();
    expect(completed).toBe(false);
    await child.stdin.write("exit");
    released = true;
    expect(await child.exited).toBe(17);
    expect(await persistence).toEqual({});
    expect((await journal.list()).records).toEqual([record()]);
  } finally {
    if (!released && child.exitCode === null) child.kill();
    try {
      await child.stdin.end();
    } catch {}
    await child.exited;
  }
});
