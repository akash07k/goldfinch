import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { ConversationEvent } from "contracts";
import { waitForAbort } from "../../wait-for-abort";
import { trackRuntimeOperation, type ConversationRuntime } from "../lifecycle/conversation-runtime";

export function createProviderRefresh(
  retained: Map<string, ConversationRuntime>,
  publish: () => void,
  enabled: () => boolean,
  send: (event: ConversationEvent) => void,
) {
  let revision = 0;
  let fullRevision = 0;
  const changes = new Map<string, number>();

  async function refresh(
    record: ConversationRuntime,
    providers?: string[],
    signal?: AbortSignal,
    localOnly = false,
  ) {
    const runtime = record.providerRuntime;
    if (
      !runtime ||
      record.release ||
      record.status === "failed" ||
      record.status === "closed" ||
      (providers && !providers.length)
    )
      return;
    const run = async () => {
      signal?.throwIfAborted();
      if (record.reloading) await waitForAbort(record.reloading, signal);
      if (signal?.aborted) throw new Error("Provider refresh canceled.");
      const result = await runtime.refresh({
        ...(providers ? { providers } : {}),
        ...(signal ? { signal } : {}),
        ...(localOnly || !signal ? { allowNetwork: false } : {}),
      });
      if (
        signal?.aborted ||
        result.aborted ||
        result.errors.size ||
        (!providers && runtime.getError())
      )
        throw new Error("Cannot refresh Pi provider models.");
    };
    const previous = record.providerRefresh ?? Promise.resolve();
    let started = false;
    const execute = () => {
      signal?.throwIfAborted();
      started = true;
      return run();
    };
    const pending = previous.then(execute, execute);
    record.providerRefresh = pending;
    const tracked = trackRuntimeOperation(record, pending);
    const finish = () => {
      if (record.providerRefresh === pending) record.providerRefresh = undefined;
      publish();
    };
    const settled = tracked.finally(finish);
    try {
      await waitForAbort(settled, signal);
    } catch (error) {
      // Keep canceled queued work in the ordering chain, but not in Quit's active work.
      if (signal?.aborted && !started) record.operations.delete(pending);
      throw error;
    }
  }

  return {
    revision: () => revision,
    prepare(record: ConversationRuntime) {
      if (enabled() && process.env.PI_OFFLINE === undefined)
        record.automaticRefresh = new AbortController();
    },
    opened(record: ConversationRuntime) {
      record.status = "ready";
      const controller = record.automaticRefresh;
      if (!controller || controller.signal.aborted) return;
      if (!enabled() || process.env.PI_OFFLINE !== undefined) {
        controller.abort();
        return;
      }
      const report = (message: string) => {
        record.diagnostics.push({ type: "warning", message });
        send({
          type: "conversation-notice",
          sessionId: record.manager.getSessionId(),
          message,
          level: "warning",
        });
        publish();
      };
      const timer = setTimeout(() => {
        if (controller.signal.aborted) return;
        controller.abort();
        report("Automatic provider catalog refresh timed out.");
      }, 15_000);
      void refresh(record, undefined, controller.signal)
        .catch(() => {
          if (!controller.signal.aborted) report("Automatic provider catalog refresh failed.");
        })
        .finally(() => {
          clearTimeout(timer);
          if (record.automaticRefresh === controller) record.automaticRefresh = undefined;
        });
    },
    cancel() {
      for (const record of retained.values()) record.automaticRefresh?.abort();
    },
    close(record: ConversationRuntime) {
      record.stopping = true;
      record.automaticRefresh?.abort();
    },
    async initialize(record: ConversationRuntime, runtime: ModelRuntime, startedAt: number) {
      record.providerRuntime = runtime;
      const changed = [...changes].filter(([, value]) => value > startedAt).map(([id]) => id);
      await refresh(record, fullRevision > startedAt ? undefined : changed);
    },
    async changed(provider?: string, signal?: AbortSignal) {
      signal?.throwIfAborted();
      revision++;
      if (provider) changes.set(provider, revision);
      else fullRevision = revision;
      const results = await Promise.allSettled(
        [...retained.values()].map((record) =>
          refresh(record, provider ? [provider] : undefined, signal, true),
        ),
      );
      if (results.some((result) => result.status === "rejected"))
        throw new Error("Cannot refresh one or more session provider catalogs.");
    },
  };
}
