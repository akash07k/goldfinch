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
type PendingValue = Exclude<InputResponse["value"], null> | undefined;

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
          !(value === "trust-parent" && request.parent)))
    ) {
      throw new Error("Response does not match the input request.");
    }
    item.finish(value === null ? undefined : value);
  }

  function cancelAll() {
    for (const { finish } of pending.values()) finish(undefined);
  }

  return {
    ask: askAny,
    respond,
    cancelAll,
    pending: () => [...pending.values()].map(({ request }) => request),
    close() {
      closed = true;
      cancelAll();
    },
  };
}
