import { validateConversationSelection, type ConversationSelection } from "contracts";
import { randomId } from "../../platform/random-id";
import { pauseDeletionDraft } from "../../sessions/recovery/deletion-draft";
import type { createLocalDrafts } from "./local-drafts";

type Store = ReturnType<typeof createLocalDrafts>;
type Capture = ReturnType<Store["captureOwn"]>;
export type RemoteDraft = {
  owner: string;
  selection: ConversationSelection;
  instance: string;
  revision: number;
};
type HeldDraft = {
  capture: Capture;
  control: ReturnType<typeof pauseDeletionDraft>;
  timer: ReturnType<typeof setTimeout>;
  ready: boolean;
};
type Pending = {
  owner: string;
  phase: string;
  resolve: (message: Record<string, unknown>) => void;
  reject: (error: Error) => void;
};

const requestTimeout = 10_000;
const pauseTimeout = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function messageText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function createDraftCoordinator(store: Store, owner: string, channel: BroadcastChannel) {
  const instance = randomId();
  const pending = new Map<string, Pending>();
  const held = new Map<string, HeldDraft>();
  let closed = false;

  function send(message: Record<string, unknown>) {
    if (closed) throw new Error("Draft coordination is unavailable.");
    channel.postMessage(message);
  }

  function release(id: string) {
    const operation = held.get(id);
    if (!operation) return;
    held.delete(id);
    clearTimeout(operation.timer);
    operation.control.release();
  }

  function reply(id: string, phase: string, result: Record<string, unknown>) {
    send({ kind: "reply", id, phase, owner, ...result });
  }

  async function handle(message: Record<string, unknown>) {
    const { kind, id } = message;
    if (typeof id !== "string" || !id) return;
    if (kind === "reply") {
      const request = pending.get(id);
      if (request && request.owner === message.owner && request.phase === message.phase)
        request.resolve(message);
      return;
    }
    if (message.owner !== owner || typeof kind !== "string") return;
    if (kind === "cancel") {
      release(id);
      return;
    }
    if (kind === "commit") {
      const operation = held.get(id);
      if (!operation?.ready) {
        reply(id, kind, { error: "The draft deletion is no longer prepared." });
        return;
      }
      try {
        operation.control.discardSaved(() => store.removeCaptured(operation.capture));
        release(id);
        reply(id, kind, { ok: true });
      } catch (error) {
        release(id);
        reply(id, kind, { error: messageText(error) });
      }
      return;
    }
    if (kind !== "capture" && kind !== "prepare") return;
    try {
      const selection = validateConversationSelection(message.selection);
      const capture = store.captureOwn(owner, selection);
      if (kind === "capture") {
        reply(id, kind, { ok: true, instance, revision: capture.revision });
        return;
      }
      if (message.instance !== instance || message.revision !== capture.revision)
        throw new Error("The saved draft changed. Refresh before deleting it.");
      if (held.has(id)) throw new Error("Draft deletion is already in progress.");
      const control = pauseDeletionDraft(selection.sessionFile);
      const operation: HeldDraft = {
        capture,
        control,
        ready: false,
        timer: setTimeout(() => release(id), pauseTimeout),
      };
      held.set(id, operation);
      const editor = await control.settle();
      if (held.get(id) !== operation) return;
      if (editor && editor.text !== selection.draft)
        throw new Error("The draft editor changed. Refresh before deleting it.");
      operation.ready = true;
      reply(id, kind, { ok: true });
    } catch (error) {
      release(id);
      reply(id, kind, { error: messageText(error) });
    }
  }

  function onMessage(event: MessageEvent<unknown>) {
    if (isRecord(event.data))
      void handle(event.data).catch((error: unknown) =>
        console.error("Draft coordination failed:", error),
      );
  }
  channel.addEventListener("message", onMessage);

  function request(
    id: string,
    target: string,
    phase: string,
    fields: Record<string, unknown> = {},
    signal?: AbortSignal,
  ) {
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      if (closed) {
        reject(new Error("Draft coordination is unavailable."));
        return;
      }
      let timer: ReturnType<typeof setTimeout>;
      function finish(error?: Error, message?: Record<string, unknown>) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        pending.delete(id);
        if (error) reject(error);
        else if (message?.ok === true) resolve(message);
        else
          reject(
            new Error(
              typeof message?.error === "string" ? message.error : "Invalid draft response.",
            ),
          );
      }
      function cancel() {
        try {
          if (phase === "prepare") send({ kind: "cancel", id, owner: target });
          finish(new Error("Draft deletion canceled."));
        } catch (error) {
          finish(new Error(`Cannot cancel draft coordination: ${messageText(error)}`));
        }
      }
      timer = setTimeout(() => {
        try {
          if (phase === "prepare") send({ kind: "cancel", id, owner: target });
          finish(
            new Error(
              phase === "commit"
                ? "The deletion outcome is unconfirmed. Refresh the saved drafts."
                : "Cannot reach the draft owner. The draft was preserved.",
            ),
          );
        } catch (error) {
          finish(new Error(`Cannot contact the draft owner: ${messageText(error)}`));
        }
      }, requestTimeout);
      pending.set(id, {
        owner: target,
        phase,
        resolve: (message) => finish(undefined, message),
        reject: (error) => finish(error),
      });
      if (signal?.aborted) {
        cancel();
        return;
      }
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        send({ kind: phase, id, owner: target, ...fields });
      } catch (error) {
        finish(new Error(messageText(error)));
      }
    });
  }

  return {
    async capture(
      target: string,
      selection: ConversationSelection,
      signal?: AbortSignal,
    ): Promise<RemoteDraft> {
      const response = await request(randomId(), target, "capture", { selection }, signal);
      if (
        typeof response.instance !== "string" ||
        typeof response.revision !== "number" ||
        !Number.isSafeInteger(response.revision)
      )
        throw new Error("Invalid draft owner response.");
      return { owner: target, selection, instance: response.instance, revision: response.revision };
    },
    async prepare(target: RemoteDraft, signal: AbortSignal) {
      const id = randomId();
      await request(id, target.owner, "prepare", target, signal);
      return {
        commit: async () => {
          await request(id, target.owner, "commit");
        },
        cancel: () => send({ kind: "cancel", id, owner: target.owner }),
      };
    },
    close() {
      if (closed) return;
      for (const id of held.keys()) release(id);
      for (const request of pending.values())
        request.reject(new Error("Draft coordination is unavailable."));
      channel.removeEventListener("message", onMessage);
      channel.close();
      closed = true;
    },
  };
}
