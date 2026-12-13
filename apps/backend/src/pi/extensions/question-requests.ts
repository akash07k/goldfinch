import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  validateQuestionFormRequest,
  validateQuestionFormSubmission,
  validateQuestionRecoveryRecord,
  type QuestionForm,
  type QuestionFormRequest,
  type QuestionFormResponse,
} from "contracts";
import { QuestionJournalConflict, type createQuestionJournal } from "./question-journal";
import {
  createQuestionLifecycle,
  type QuestionIdentity,
  type QuestionProvenance,
} from "./question-lifecycle";

type Journal = ReturnType<typeof createQuestionJournal>;

export function createQuestionRequests(
  journal: Journal,
  reportError: (error: Error) => void,
  recoveryChanged: () => void = () => {},
) {
  function report(error: Error) {
    try {
      reportError(error);
    } catch {
      process.emitWarning("Cannot report a question journal failure.");
    }
  }

  function notifyRecovery() {
    try {
      recoveryChanged();
    } catch (error) {
      report(error instanceof Error ? error : new Error(String(error)));
    }
  }

  const pending = new Map<string, QuestionFormRequest>();
  const identities = new Map<string, QuestionIdentity>();
  const listeners = new Set<() => void>();
  const lifecycle = createQuestionLifecycle(async (record) => {
    try {
      const result = await journal.persist(record);
      notifyRecovery();
      if (result.cleanupError) report(result.cleanupError);
    } catch (error) {
      if (error instanceof QuestionJournalConflict) {
        notifyRecovery();
        if (error.cleanupError) report(error.cleanupError);
        return error.accepted();
      }
      throw error;
    }
  });
  let initializing: Promise<void> | undefined;

  function changed(notify: () => void) {
    notify();
    for (const listener of listeners) listener();
  }

  function initialize(): Promise<void> {
    initializing ??= (async () => {
      const { records, errors } = await journal.list();
      for (const error of errors) report(error);
      for (const record of records) {
        lifecycle.restore(record);
        identities.set(record.requestId, {
          sessionId: record.sessionId,
          requestId: record.requestId,
          toolCallId: record.toolCallId,
        });
      }
    })().catch((error: unknown) => {
      initializing = undefined;
      throw error;
    });
    return initializing;
  }

  async function ask(
    sessionId: string,
    toolCallId: string,
    form: QuestionForm,
    notify: () => void,
    signal?: AbortSignal,
    canAsk: () => boolean = () => true,
  ): Promise<{
    requestId: string;
    toolCallId: string;
    response: QuestionFormResponse;
    submissionId?: string;
    provenance?: QuestionProvenance;
  }> {
    const request = structuredClone(
      validateQuestionFormRequest({
        method: "question-form",
        id: randomUUID(),
        sessionId,
        toolCallId,
        form,
      }),
    );
    const identity = { sessionId, requestId: request.id, toolCallId };
    await initialize();
    if (signal?.aborted || !canAsk())
      return { requestId: request.id, toolCallId, response: { outcome: "interrupted" } };
    const completion = lifecycle.open(identity, request.form);
    identities.set(request.id, identity);
    pending.set(request.id, request);
    const interrupt = () => {
      void lifecycle.interrupt(identity).catch((error: unknown) => {
        report(error instanceof Error ? error : new Error(String(error)));
      });
    };
    signal?.addEventListener("abort", interrupt, { once: true });
    changed(notify);
    try {
      const response = await completion;
      const accepted = lifecycle.accepted(identity);
      return {
        requestId: request.id,
        toolCallId,
        response,
        ...(accepted
          ? { submissionId: accepted.submissionId, provenance: accepted.provenance }
          : {}),
      };
    } finally {
      signal?.removeEventListener("abort", interrupt);
      pending.delete(request.id);
      changed(notify);
    }
  }

  async function submit(input: unknown, provenance: QuestionProvenance, authorize?: () => void) {
    const submission = validateQuestionFormSubmission(input);
    if (submission.response.outcome === "interrupted")
      throw new Error("An interruption cannot be submitted as an answer.");
    await initialize();
    const known = identities.get(submission.id);
    const identity =
      known?.sessionId === submission.sessionId
        ? known
        : { sessionId: submission.sessionId, requestId: submission.id, toolCallId: "" };
    const status = await lifecycle.submit(
      identity,
      submission.submissionId,
      submission.response,
      provenance,
      authorize,
    );
    return { status };
  }

  async function interrupt(sessionId: string, requestId: string) {
    await initialize();
    const identity = identities.get(requestId);
    if (!identity || identity.sessionId !== sessionId) return "unknown";
    return lifecycle.interrupt(identity);
  }

  async function interruptSession(sessionId: string) {
    const active = [...pending.values()].filter((request) => request.sessionId === sessionId);
    const results = await Promise.allSettled(
      active.map((request) => interrupt(sessionId, request.id)),
    );
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "Cannot interrupt questions");
  }

  async function recovery() {
    await initialize();
    const { records, errors } = await journal.list();
    for (const error of errors) report(error);
    return { records, unreadable: errors.length };
  }

  async function dismissRecovery(input: unknown) {
    const record = validateQuestionRecoveryRecord(input);
    await initialize();
    const status = await journal.dismiss(record);
    if (status === "removed") notifyRecovery();
    return { status };
  }

  async function restoreRecorded(input: unknown) {
    const record = validateQuestionRecoveryRecord(input);
    await initialize();
    const identity = {
      sessionId: record.sessionId,
      requestId: record.requestId,
      toolCallId: record.toolCallId,
    };
    const existing = lifecycle.accepted(identity);
    if (existing) {
      if (!isDeepStrictEqual(existing, record))
        throw new Error("Recorded question answer differs.");
      return;
    }
    if (identities.has(identity.requestId))
      throw new Error("Recorded question identity is in use.");
    lifecycle.restore(record);
    identities.set(identity.requestId, identity);
  }

  return {
    ask,
    submit,
    interrupt,
    interruptSession,
    recovery,
    dismissRecovery,
    restoreRecorded,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getPending(sessionId: string, requestId: string) {
      const request = pending.get(requestId);
      const identity = identities.get(requestId);
      return request?.sessionId === sessionId && identity && lifecycle.isPending(identity)
        ? structuredClone(request)
        : undefined;
    },
    status(sessionId: string, requestId: string) {
      const identity = identities.get(requestId);
      return identity?.sessionId === sessionId ? lifecycle.status(identity) : "unknown";
    },
    pending(sessionId: string) {
      return [...pending.values()]
        .filter((request) => request.sessionId === sessionId)
        .map((request) => structuredClone(request));
    },
  };
}
