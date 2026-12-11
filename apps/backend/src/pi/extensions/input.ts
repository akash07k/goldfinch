import { randomUUID } from "node:crypto";
import type { ExtensionUIDialogOptions } from "@earendil-works/pi-coding-agent";
import {
  validateInputRequest,
  validateInputResponse,
  type InputRequest,
  type InputResponse,
} from "contracts";

type RequestDetails<T = InputRequest> = T extends InputRequest
  ? Omit<T, "id" | "sessionId" | "expiresAt">
  : never;
type QuestionDetails = Extract<RequestDetails, { method: "question" }>;
type OtherDetails = Exclude<RequestDetails, QuestionDetails>;
type PendingValue = Exclude<InputResponse["value"], null> | undefined;

export function createInputRequests(
  sessionId: string,
  onChange: () => void,
  canAsk: (details: OtherDetails) => boolean = () => true,
) {
  let closed = false;
  const pending = new Map<
    string,
    { request: InputRequest; finish: (value: PendingValue) => void }
  >();

  function askAny(details: OtherDetails, options?: ExtensionUIDialogOptions) {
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
        typeof value === "object")
    ) {
      throw new Error("Response does not match the input request.");
    }
    item.finish(value === null ? undefined : value);
  }

  function cancelAll() {
    for (const { finish } of pending.values()) finish(undefined);
  }

  return {
    ask,
    respond,
    cancelAll,
    pending: () => [...pending.values()].map(({ request }) => request),
    close() {
      closed = true;
      cancelAll();
    },
  };
}
