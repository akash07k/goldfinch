import { randomUUID } from "node:crypto";
import type { ExtensionUIDialogOptions } from "@earendil-works/pi-coding-agent";
import {
  validateInputRequest,
  validateInputResponse,
  type InputRequest,
  type InputResponse,
  type QuestionResponse,
} from "contracts";

type RequestDetails<T = InputRequest> = T extends InputRequest
  ? Omit<T, "id" | "sessionId" | "expiresAt">
  : never;
type QuestionDetails = Extract<RequestDetails, { method: "question" }>;
type OtherDetails = Exclude<RequestDetails, QuestionDetails>;
type PendingValue = Exclude<InputResponse["value"], null> | undefined;

function validateQuestionAnswer(
  request: Extract<InputRequest, { method: "question" }>,
  value: QuestionResponse,
) {
  if (value.answers.length !== request.questions.length)
    throw new Error("Response does not match the questions.");
  for (const [index, question] of request.questions.entries()) {
    const answer = value.answers[index]!;
    const selected = answer.selected;
    if (
      new Set(selected).size !== selected.length ||
      (question.kind === "text" && selected.length > 0) ||
      (question.kind === "single" && selected.length > 1) ||
      (question.kind !== "text" &&
        selected.some((label) => !question.options.some((option) => option.label === label))) ||
      (answer.skipped && (selected.length > 0 || answer.custom.trim() || answer.comment.trim())) ||
      (!answer.skipped && selected.length === 0 && !answer.custom.trim())
    ) {
      throw new Error("Response does not match the questions.");
    }
  }
}

export function createInputRequests(
  sessionId: string,
  onChange: () => void,
  canAsk: (details: RequestDetails) => boolean = () => true,
) {
  let closed = false;
  const pending = new Map<
    string,
    { request: InputRequest; finish: (value: PendingValue) => void }
  >();

  function askAny(details: RequestDetails, options?: ExtensionUIDialogOptions) {
    if (closed || !canAsk(details) || options?.signal?.aborted) return Promise.resolve(undefined);
    const request = validateInputRequest({
      ...details,
      id: randomUUID(),
      sessionId,
      ...(options?.timeout ? { expiresAt: Date.now() + options.timeout } : {}),
    });
    return new Promise<PendingValue>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (value: PendingValue) => {
        if (!pending.delete(request.id)) return;
        if (timer !== undefined) clearTimeout(timer);
        options?.signal?.removeEventListener("abort", cancel);
        onChange();
        resolve(value);
      };
      const cancel = () => finish(undefined);
      pending.set(request.id, { request, finish });
      options?.signal?.addEventListener("abort", cancel, { once: true });
      if (options?.timeout) timer = setTimeout(cancel, options.timeout);
      onChange();
    });
  }

  async function ask(details: OtherDetails, options?: ExtensionUIDialogOptions) {
    const value = await askAny(details, options);
    if (typeof value === "object") throw new Error("Invalid input response.");
    return value;
  }

  async function askQuestions(
    details: Omit<QuestionDetails, "method">,
    options?: ExtensionUIDialogOptions,
  ) {
    for (const question of details.questions) {
      if (question.kind === "text") continue;
      const labels = question.options.map((option) => option.label);
      if (new Set(labels).size !== labels.length)
        throw new Error("Question options must be distinct.");
    }
    const value = await askAny({ ...details, method: "question" }, options);
    if (value !== undefined && typeof value !== "object")
      throw new Error("Invalid question response.");
    return value;
  }

  function respond(responseSessionId: string, id: string, value: InputResponse["value"]) {
    const item = pending.get(id);
    if (responseSessionId !== sessionId || !item) {
      throw new Error("Input request is no longer pending for this session.");
    }
    const request = item.request;
    validateInputResponse({ sessionId: responseSessionId, id, value });
    if (
      value !== null &&
      ((request.method === "select" &&
        (typeof value !== "string" || !request.options.includes(value))) ||
        ((request.method === "input" || request.method === "editor") &&
          typeof value !== "string") ||
        (request.method === "confirm" && typeof value !== "boolean") ||
        (request.method === "project-trust" &&
          typeof value !== "boolean" &&
          value !== "trust-session" &&
          value !== "deny-session" &&
          !(value === "trust-parent" && request.parent)) ||
        (request.method === "question" && typeof value !== "object"))
    ) {
      throw new Error("Response does not match the input request.");
    }
    if (request.method === "question" && value !== null) {
      if (typeof value !== "object") throw new Error("Response does not match the questions.");
      validateQuestionAnswer(request, value);
    }
    item.finish(value === null ? undefined : value);
  }

  function cancelAll() {
    for (const { finish } of pending.values()) finish(undefined);
  }

  return {
    ask,
    askQuestions,
    respond,
    cancelAll,
    pending: () => [...pending.values()].map(({ request }) => request),
    close() {
      closed = true;
      cancelAll();
    },
  };
}
