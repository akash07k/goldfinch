import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Database } from "bun:sqlite";
import { validateQuestionRecoveryRecord } from "contracts";
import { isErrorCode, readUtf8 } from "../../storage/atomic-file";
import type { AcceptedQuestion, QuestionIdentity } from "./question-lifecycle";

export class QuestionJournalConflict extends Error {
  readonly #record: AcceptedQuestion;

  constructor(
    record: AcceptedQuestion,
    readonly cleanupError?: Error,
  ) {
    super("Question already has a different accepted response.");
    this.#record = record;
  }

  accepted(): AcceptedQuestion {
    return structuredClone(this.#record);
  }
}

function recordName(identity: QuestionIdentity) {
  const digest = createHash("sha256")
    .update(JSON.stringify([identity.sessionId, identity.requestId]))
    .digest("hex");
  return `${digest}.json`;
}

export function createQuestionJournal(dataRoot: string) {
  const directory = join(dataRoot, "question-answers");

  async function serialized<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(dataRoot, { recursive: true });
    const lock = new Database(join(dataRoot, "question-journal-lock.sqlite"));
    try {
      const deadline = performance.now() + 30_000;
      while (true) {
        try {
          lock.exec("BEGIN IMMEDIATE");
          break;
        } catch (error) {
          if (!isErrorCode(error, "SQLITE_BUSY")) throw error;
          if (performance.now() >= deadline)
            throw new Error("Cannot acquire question journal lock.", { cause: error });
          await Bun.sleep(10);
        }
      }
      try {
        const result = await operation();
        lock.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          lock.exec("ROLLBACK");
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "Cannot release question journal lock.");
        }
        throw error;
      }
    } finally {
      lock.close();
    }
  }

  async function read(name: string): Promise<AcceptedQuestion> {
    const record = validateQuestionRecoveryRecord(
      JSON.parse(await readUtf8(join(directory, name))),
    );
    if (recordName(record) !== name) throw new Error("Question journal identity does not match.");
    return record;
  }

  async function list() {
    let names: string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return { records: [], errors: [] };
      throw error;
    }
    const records: AcceptedQuestion[] = [];
    const errors: Error[] = [];
    for (const name of names) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) {
        errors.push(new Error(`Unrecognized question journal entry: ${name}`));
        continue;
      }
      try {
        records.push(await read(name));
      } catch {
        errors.push(new Error(`Cannot read question journal entry: ${name}`));
      }
    }
    return { records, errors };
  }

  async function persist(input: AcceptedQuestion): Promise<{ cleanupError?: Error }> {
    const record = structuredClone(validateQuestionRecoveryRecord(input));
    await mkdir(directory, { recursive: true });
    const name = recordName(record);
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    const destination = join(directory, name);
    let created = false;
    let published = false;
    try {
      const file = await open(temporary, "wx", 0o600);
      created = true;
      try {
        await file.writeFile(JSON.stringify(record));
        await file.sync();
      } catch (error) {
        try {
          await file.close();
        } catch (closeError) {
          throw new AggregateError([error, closeError], "Cannot close question journal entry.");
        }
        throw error;
      }
      await file.close();
      try {
        await link(temporary, destination);
      } catch (error) {
        if (!isErrorCode(error, "EEXIST")) throw error;
        const existing = await read(name);
        if (!isDeepStrictEqual(existing, record)) throw new QuestionJournalConflict(existing);
      }
      published = true;
    } catch (error) {
      if (created) {
        try {
          await unlink(temporary);
        } catch (cleanupError) {
          if (!isErrorCode(cleanupError, "ENOENT")) {
            if (error instanceof QuestionJournalConflict)
              throw new QuestionJournalConflict(
                error.accepted(),
                new Error("Cannot clean up question journal entry.", { cause: cleanupError }),
              );
            throw new AggregateError(
              [error, cleanupError],
              "Cannot write question journal record.",
            );
          }
        }
      }
      throw error;
    }
    if (published) {
      try {
        await unlink(temporary);
      } catch (error) {
        return {
          cleanupError: new Error("Cannot clean up question journal entry.", { cause: error }),
        };
      }
    }
    return {};
  }

  async function dismiss(input: AcceptedQuestion): Promise<"removed" | "unknown"> {
    const expected = validateQuestionRecoveryRecord(input);
    const name = recordName(expected);
    let current: AcceptedQuestion;
    try {
      current = await read(name);
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return "unknown";
      throw error;
    }
    if (!isDeepStrictEqual(current, expected)) throw new Error("Question journal record changed.");
    try {
      await unlink(join(directory, name));
    } catch (error) {
      if (isErrorCode(error, "ENOENT")) return "unknown";
      throw error;
    }
    return "removed";
  }

  return {
    list,
    persist: (input: AcceptedQuestion) => serialized(() => persist(input)),
    dismiss: (input: AcceptedQuestion) => serialized(() => dismiss(input)),
  };
}
