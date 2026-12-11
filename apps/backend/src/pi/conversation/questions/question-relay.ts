import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  validateQuestionFormResponse,
  validateQuestionFormSubmission,
  type QuestionFormResponse,
  type QuestionFormSubmission,
} from "contracts";
import type { createQuestionRequests } from "../../extensions/question-requests";
import type { ConversationRuntime } from "../lifecycle/conversation-runtime";
import { quitSessionName } from "../lifecycle/quit-session";

type Questions = ReturnType<typeof createQuestionRequests>;
type Relay = {
  source: string;
  destination: string;
  requestId: string;
  sourceRecord: ConversationRuntime;
  destinationRecord: ConversationRuntime;
  busy: boolean;
};

export function createQuestionRelay(
  questions: Questions,
  sessions: Map<string, ConversationRuntime>,
  admissionOpen: () => boolean,
) {
  const approvals = new Map<string, Relay>();

  function session(id: string) {
    const record = sessions.get(id);
    if (!record || record.stopping || record.release || !admissionOpen())
      throw new Error("The session is no longer available.");
    return record;
  }

  function context(id: string) {
    const record = session(id);
    return { sessionId: id, name: quitSessionName(record.manager), cwd: record.manager.getCwd() };
  }

  function request(source: string, destination: string, requestId: string) {
    if (source === destination) throw new Error("Relay requires two different sessions.");
    const sourceContext = context(source);
    const destinationContext = context(destination);
    const question = questions.getPending(source, requestId);
    if (!question) throw new Error("The question is no longer pending.");
    return { source: sourceContext, destination: destinationContext, question };
  }

  function sourceOutcome(source: string, requestId: string) {
    const status = questions.status(source, requestId);
    if (status === "pending") return undefined;
    return status === "accepted" ? "settled" : status;
  }

  async function confirm(
    destination: string,
    source: string,
    requestId: string,
    title: string,
    message: string,
    signal?: AbortSignal,
  ) {
    const destinationRecord = session(destination);
    const controller = new AbortController();
    const unsubscribe = questions.subscribe(() => {
      const status = sourceOutcome(source, requestId);
      if (status && status !== "settling") controller.abort();
    });
    try {
      const status = sourceOutcome(source, requestId);
      if (status) return status;
      const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      const decision = await destinationRecord.inputs.ask(
        { method: "confirm", title, message },
        { signal: combined },
      );
      if (signal?.aborted) return "interrupted";
      if (
        sessions.get(destination) !== destinationRecord ||
        destinationRecord.stopping ||
        destinationRecord.release ||
        !admissionOpen()
      )
        return "session-closed";
      const current = sourceOutcome(source, requestId);
      if (current) return current;
      return decision === true ? "approved" : decision === false ? "declined" : "cancelled";
    } finally {
      unsubscribe();
    }
  }

  function list(destination: string) {
    session(destination);
    return [...sessions.keys()]
      .filter((source) => source !== destination)
      .flatMap((source) =>
        questions
          .pending(source)
          .filter((item) => questions.getPending(source, item.id))
          .map(({ id }) => ({ sessionId: source, requestId: id })),
      );
  }

  async function open(
    destination: string,
    source: string,
    requestId: string,
    signal?: AbortSignal,
  ) {
    session(destination);
    const status = sourceOutcome(source, requestId);
    if (status) return { status } as const;
    const details = request(source, destination, requestId);
    const sourceRecord = session(source);
    const destinationRecord = session(destination);
    const confirmation = await confirm(
      destination,
      source,
      requestId,
      "Approve question relay?",
      `Allow the destination session to receive this question?\n\n${JSON.stringify(details, null, 2)}`,
      signal,
    );
    if (confirmation !== "approved") return { status: confirmation } as const;
    if (session(source) !== sourceRecord || session(destination) !== destinationRecord)
      throw new Error("The relay session changed.");
    const current = request(source, destination, requestId);
    if (!isDeepStrictEqual(current, details)) throw new Error("The relay request changed.");
    const relayId = randomUUID();
    approvals.set(relayId, {
      source,
      destination,
      requestId,
      sourceRecord,
      destinationRecord,
      busy: false,
    });
    return { status: "approved", relayId, question: current.question } as const;
  }

  async function answer(
    destination: string,
    relayId: string,
    input: QuestionFormSubmission,
    signal?: AbortSignal,
  ) {
    session(destination);
    const submission = structuredClone(validateQuestionFormSubmission(input));
    const relay = approvals.get(relayId);
    const provenance = { kind: "agent", sessionId: destination } as const;
    if (!relay) return questions.submit(submission, provenance);
    if (
      relay.destination !== destination ||
      relay.source !== submission.sessionId ||
      relay.requestId !== submission.id
    )
      throw new Error("The relay does not match this response.");
    if (relay.busy) throw new Error("A relay response is already awaiting authorization.");
    const status = sourceOutcome(relay.source, relay.requestId);
    if (status) {
      if (status !== "settling") approvals.delete(relayId);
      return { status } as const;
    }
    if (
      session(relay.source) !== relay.sourceRecord ||
      session(destination) !== relay.destinationRecord
    )
      throw new Error("The relay session changed.");
    const details = request(relay.source, destination, relay.requestId);
    const response: QuestionFormResponse = structuredClone(
      validateQuestionFormResponse(details.question.form, submission.response),
    );
    if (response.outcome === "interrupted")
      throw new Error("An interruption cannot be submitted as an answer.");
    relay.busy = true;
    try {
      const confirmation = await confirm(
        destination,
        relay.source,
        relay.requestId,
        "Authorize relayed answer?",
        `Allow this exact answer to be submitted to the source session?\n\n${JSON.stringify(
          { ...details, response },
          null,
          2,
        )}`,
        signal,
      );
      if (confirmation !== "approved") return { status: confirmation } as const;
      const binding = structuredClone({ ...submission, response });
      let available = true;
      const result = await questions.submit(binding, provenance, () => {
        if (signal?.aborted || !available || approvals.get(relayId) !== relay)
          throw new Error("The response authorization is no longer valid.");
        if (
          session(relay.source) !== relay.sourceRecord ||
          session(destination) !== relay.destinationRecord
        )
          throw new Error("The relay session changed.");
        const current = request(relay.source, destination, relay.requestId);
        if (!isDeepStrictEqual(current, details)) throw new Error("The relay request changed.");
        available = false;
        approvals.delete(relayId);
      });
      if (result.status !== "accepted") approvals.delete(relayId);
      return result;
    } finally {
      relay.busy = false;
    }
  }

  const unsubscribe = questions.subscribe(() => {
    for (const [id, relay] of approvals) {
      const status = sourceOutcome(relay.source, relay.requestId);
      if (status && status !== "settling") approvals.delete(id);
    }
  });

  return {
    list,
    open,
    answer,
    close() {
      approvals.clear();
      unsubscribe();
    },
  };
}
