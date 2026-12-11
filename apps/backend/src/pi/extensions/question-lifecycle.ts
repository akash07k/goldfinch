import { isDeepStrictEqual } from "node:util";
import {
  validateQuestionForm,
  validateQuestionFormResponse,
  type QuestionForm,
  type QuestionFormResponse,
} from "contracts";

export type QuestionIdentity = { sessionId: string; requestId: string; toolCallId: string };
export type QuestionProvenance = { kind: "user" } | { kind: "agent"; sessionId: string };
export type AcceptedQuestion = QuestionIdentity & {
  submissionId: string;
  form: QuestionForm;
  response: QuestionFormResponse;
  provenance: QuestionProvenance;
};
type Outcome = "accepted" | "settled" | "interrupted" | "unknown";
type RequestState =
  | { status: "pending" }
  | { status: "settling"; attempt: Promise<Outcome> }
  | { status: "accepted"; record: AcceptedQuestion }
  | { status: "interrupted" };

type Request = {
  identity: QuestionIdentity;
  form: QuestionForm;
  state: RequestState;
  finish: (response: QuestionFormResponse) => void;
};

type Submission = {
  identity: QuestionIdentity;
  response: QuestionFormResponse;
  provenance: QuestionProvenance;
  attempt: Promise<Outcome>;
};

export function createQuestionLifecycle(
  persist: (accepted: AcceptedQuestion) => Promise<void | AcceptedQuestion>,
) {
  const requests = new Map<string, Request>();
  const submissions = new Map<string, Submission>();

  function find(identity: QuestionIdentity): Request | undefined {
    const request = requests.get(identity.requestId);
    return request && isDeepStrictEqual(request.identity, identity) ? request : undefined;
  }

  function open(identity: QuestionIdentity, input: unknown): Promise<QuestionFormResponse> {
    if (!identity.sessionId || !identity.requestId || !identity.toolCallId)
      throw new Error("Question identity is incomplete.");
    if (requests.has(identity.requestId)) throw new Error("Question request already exists.");
    const form = structuredClone(validateQuestionForm(input));
    const completion = Promise.withResolvers<QuestionFormResponse>();
    requests.set(identity.requestId, {
      identity: { ...identity },
      form,
      state: { status: "pending" },
      finish: completion.resolve,
    });
    return completion.promise;
  }

  function restore(input: AcceptedQuestion): void {
    const record = structuredClone(input);
    if (!record.sessionId || !record.requestId || !record.toolCallId || !record.submissionId)
      throw new Error("Question submission identity is incomplete.");
    if (requests.has(record.requestId) || submissions.has(record.submissionId))
      throw new Error("Question recovery identity is already in use.");
    const form = validateQuestionForm(record.form);
    const response = validateQuestionFormResponse(form, record.response);
    const identity = {
      sessionId: record.sessionId,
      requestId: record.requestId,
      toolCallId: record.toolCallId,
    };
    requests.set(identity.requestId, {
      identity,
      form,
      state: { status: "accepted", record },
      finish: () => {},
    });
    submissions.set(record.submissionId, {
      identity,
      response,
      provenance: record.provenance,
      attempt: Promise.resolve("accepted"),
    });
  }

  async function submit(
    identity: QuestionIdentity,
    submissionId: string,
    input: unknown,
    provenance: QuestionProvenance,
    authorize?: () => void,
  ): Promise<Outcome> {
    if (!submissionId) throw new Error("Question submission ID is required.");
    const previous = submissions.get(submissionId);
    if (previous) {
      if (
        !isDeepStrictEqual(previous.identity, identity) ||
        !isDeepStrictEqual(previous.response, input) ||
        !isDeepStrictEqual(previous.provenance, provenance)
      )
        throw new Error("Question submission ID is already bound to another response.");
      return previous.attempt;
    }

    const request = find(identity);
    if (!request) return "unknown";
    if (request.state.status === "accepted") return "settled";
    if (request.state.status === "interrupted") return "interrupted";
    if (request.state.status === "settling") {
      await request.state.attempt;
      return submit(identity, submissionId, input, provenance, authorize);
    }

    const response = structuredClone(validateQuestionFormResponse(request.form, input));
    const origin = structuredClone(provenance);
    if (origin.kind === "agent") {
      if (!authorize) throw new Error("Agent response authorization is required.");
      authorize();
    }
    const accepted = {
      ...request.identity,
      submissionId,
      form: request.form,
      response,
      provenance: origin,
    };
    const attempt = Promise.resolve().then(async (): Promise<Outcome> => {
      let existing: void | AcceptedQuestion;
      try {
        existing = await persist(accepted);
      } catch (error) {
        request.state = { status: "pending" };
        submissions.delete(submissionId);
        throw error;
      }
      if (existing) {
        const restored = structuredClone(existing);
        let savedResponse: QuestionFormResponse;
        try {
          if (
            !isDeepStrictEqual(
              {
                sessionId: restored.sessionId,
                requestId: restored.requestId,
                toolCallId: restored.toolCallId,
              },
              request.identity,
            ) ||
            !isDeepStrictEqual(restored.form, request.form)
          )
            throw new Error("Accepted question identity does not match the pending request.");
          const winner = submissions.get(restored.submissionId);
          if (winner && restored.submissionId !== submissionId)
            throw new Error("Accepted question submission identity is already in use.");
          savedResponse = validateQuestionFormResponse(request.form, restored.response);
        } catch (error) {
          submissions.delete(submissionId);
          request.state = { status: "interrupted" };
          request.finish({ outcome: "interrupted" });
          throw error;
        }
        const sameSubmission = restored.submissionId === submissionId;
        const sameContent =
          isDeepStrictEqual(savedResponse, response) &&
          isDeepStrictEqual(restored.provenance, origin);
        submissions.delete(submissionId);
        submissions.set(restored.submissionId, {
          identity: request.identity,
          response: savedResponse,
          provenance: restored.provenance,
          attempt: Promise.resolve("accepted"),
        });
        request.state = { status: "accepted", record: restored };
        request.finish(savedResponse);
        if (sameSubmission && !sameContent)
          throw new Error("Question submission ID is already bound to another response.");
        return sameSubmission ? "accepted" : "settled";
      }
      request.state = { status: "accepted", record: accepted };
      request.finish(response);
      return "accepted";
    });
    request.state = { status: "settling", attempt };
    submissions.set(submissionId, {
      identity: { ...identity },
      response,
      provenance: origin,
      attempt,
    });
    return attempt;
  }

  async function interrupt(identity: QuestionIdentity): Promise<Outcome> {
    const request = find(identity);
    if (!request) return "unknown";
    try {
      if (request.state.status === "settling") await request.state.attempt;
    } finally {
      if (request.state.status === "pending") {
        request.state = { status: "interrupted" };
        request.finish({ outcome: "interrupted" });
      }
    }
    return request.state.status === "accepted" ? "settled" : "interrupted";
  }

  function accepted(identity: QuestionIdentity): AcceptedQuestion | undefined {
    const request = find(identity);
    return request?.state.status === "accepted" ? structuredClone(request.state.record) : undefined;
  }

  function isPending(identity: QuestionIdentity): boolean {
    return find(identity)?.state.status === "pending";
  }

  function status(identity: QuestionIdentity) {
    return find(identity)?.state.status ?? "unknown";
  }

  return { open, restore, submit, interrupt, accepted, isPending, status };
}
