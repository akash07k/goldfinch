import { randomUUID } from "node:crypto";
import type { AcknowledgeEditorAction, EditorAction } from "contracts";
import type { ConversationRuntime } from "../conversation/lifecycle/conversation-runtime";
import { currentEditorOrigin } from "./editor-origin";

type Owner = string | null;
type PendingAction = EditorAction & { owner?: Owner; claimedBy?: Owner };

export function createEditorActions(
  getRuntime: (sessionId: string) => Pick<ConversationRuntime, "diagnostics"> | undefined,
  publish: () => void,
) {
  const pending = new Map<string, PendingAction[]>();
  let shuttingDown = false;
  function assertSettled(sessionId?: string) {
    if (sessionId ? pending.has(sessionId) : pending.size > 0) {
      throw new Error("Resolve pending extension editor updates before continuing.");
    }
  }
  return {
    enqueue(
      sessionId: string,
      method: EditorAction["method"],
      text: string,
      owner: Owner | undefined = currentEditorOrigin(),
    ) {
      if (shuttingDown)
        throw new Error("Extension editor updates are unavailable during shutdown.");
      if (!getRuntime(sessionId)) throw new Error("The owning session is no longer open.");
      const actions = pending.get(sessionId) ?? [];
      actions.push({ id: randomUUID(), method, text, status: "pending", owner });
      pending.set(sessionId, actions);
      publish();
    },
    snapshot(sessionId: string) {
      return (pending.get(sessionId) ?? []).map(({ id, method, text, status }) => ({
        id,
        method,
        text,
        status,
      }));
    },
    assertSettled,
    prepareShutdown() {
      assertSettled();
      shuttingDown = true;
    },
    cancelShutdown() {
      shuttingDown = false;
    },
    claim(
      this: void,
      sessionId: string,
      id: string,
      owner: Owner = null,
      review = true,
      isActive: (owner: Owner) => boolean = () => true,
    ) {
      if (!getRuntime(sessionId)) throw new Error("The owning session is no longer open.");
      const action = pending.get(sessionId)?.[0];
      if (!action || action.id !== id) throw new Error("The editor action is no longer pending.");
      const prior = action.claimedBy !== undefined ? action.claimedBy : action.owner;
      if (prior !== undefined && prior !== owner && isActive(prior)) return "other" as const;
      if (prior !== owner && !review) return "review" as const;
      if (action.status === "claimed") {
        if (review) action.claimedBy = owner;
        return "uncertain" as const;
      }
      action.claimedBy = owner;
      action.status = "claimed";
      publish();
      return "claimed" as const;
    },
    acknowledge(
      this: void,
      { sessionId, id, error }: AcknowledgeEditorAction,
      owner: Owner = null,
    ) {
      const record = getRuntime(sessionId);
      if (!record) throw new Error("The owning session is no longer open.");
      const actions = pending.get(sessionId);
      if (!actions) return;
      const index = actions.findIndex((action) => action.id === id);
      if (index < 0) return;
      if (index !== 0) throw new Error("Editor actions must be acknowledged in order.");
      if (actions[0]?.status !== "claimed")
        throw new Error("The editor action has not been claimed.");
      if (actions[0].claimedBy !== owner)
        throw new Error("The editor action is claimed by another frontend.");
      actions.shift();
      if (!actions.length) pending.delete(sessionId);
      if (error) record.diagnostics.push({ type: "error", message: error });
      publish();
    },
  };
}
