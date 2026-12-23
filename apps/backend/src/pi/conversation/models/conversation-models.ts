import { getAgentDir, parseSessionEntries, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { ModelSelection, SessionModelScopeRequest, ThinkingSelection } from "contracts";
import { trackRuntimeOperation, type ConversationRuntime } from "../lifecycle/conversation-runtime";
import { assertRetainedHistory, samePath } from "../../sessions/manager";

export class DefaultsRuntimeChangedError extends Error {
  constructor() {
    super("The project conversation changed. Reload the defaults.");
  }
}

export type DefaultsModelContext = {
  runtime: NonNullable<ConversationRuntime["session"]>["modelRuntime"];
  projectTrusted: boolean;
  assertValid: () => void;
  applyQueueMode?: (
    field: "steeringMode" | "followUpMode",
    mode: "all" | "one-at-a-time",
  ) => boolean;
  applyImageBlocking?: (enabled: boolean) => boolean;
};

export function conversationModels(
  current: () => ConversationRuntime | undefined,
  retained: Map<string, ConversationRuntime>,
  assertAdmission: () => void,
  publish: () => void,
) {
  async function withDefaultsRuntime<T>(
    cwd: string | undefined,
    sessionId: string | undefined,
    run: (context: DefaultsModelContext | undefined) => Promise<T>,
  ): Promise<T> {
    assertAdmission();
    if (!cwd) return run(undefined);
    const record = [current(), ...retained.values()].find(
      (item) =>
        item?.status === "ready" &&
        item.session &&
        !item.release &&
        !item.reloading &&
        !item.reloadDiagnostics?.some((diagnostic) => diagnostic.type === "error") &&
        (!sessionId || item.manager.getSessionId() === sessionId) &&
        samePath(item.manager.getCwd(), cwd),
    );
    if (!record?.session) return run(undefined);
    const session = record.session;
    const projectTrusted = session.settingsManager.isProjectTrusted();
    const assertValid = () => {
      assertAdmission();
      if (
        retained.get(record.manager.getSessionId()) !== record ||
        record.status !== "ready" ||
        record.session !== session ||
        session.settingsManager.isProjectTrusted() !== projectTrusted ||
        record.release ||
        record.reloading ||
        !samePath(record.manager.getCwd(), cwd)
      )
        throw new DefaultsRuntimeChangedError();
    };
    const canApply = () => {
      assertValid();
      return (
        (sessionId !== undefined || current() === record) &&
        session.isIdle &&
        !record.preflighting &&
        !record.navigating &&
        !record.stopping &&
        !record.compacting &&
        !record.submissions.size &&
        !record.modelChanges.size &&
        record.operations.size <= 1
      );
    };
    return trackRuntimeOperation(
      record,
      Promise.resolve().then(async () => {
        assertValid();
        return run({
          runtime: session.modelRuntime,
          projectTrusted,
          assertValid,
          applyQueueMode(field, mode) {
            if (!canApply()) return false;
            if (field === "steeringMode") session.agent.steeringMode = mode;
            else session.agent.followUpMode = mode;
            publish();
            return true;
          },
          applyImageBlocking(enabled) {
            if (!canApply()) return false;
            session.settingsManager.applyOverrides({ images: { blockImages: enabled } });
            publish();
            return true;
          },
        });
      }),
    );
  }

  function selected(sessionId: string) {
    assertAdmission();
    const record = retained.get(sessionId);
    if (
      !record?.session ||
      record.status !== "ready" ||
      record.release ||
      record.manager.getSessionId() !== sessionId
    )
      throw new Error("The conversation is no longer selected or ready.");
    if (record.reloading) throw new Error("Wait for the session reload to finish.");
    if (record.navigating) throw new Error("Wait for history navigation to finish.");
    assertRetainedHistory({ parseSessionEntries }, record.manager, record.existedAtOpen);
    return { record, session: record.session };
  }

  async function catalog(sessionId: string) {
    const { record, session } = selected(sessionId);
    const all = await trackRuntimeOperation(record, session.modelRuntime.getAvailable());
    const choice = (model: (typeof all)[number]) => ({
      provider: model.provider,
      id: model.id,
      name: model.name,
      ...(model.label === undefined ? {} : { label: model.label }),
      ...(model.rank === undefined ? {} : { rank: model.rank }),
    });
    return { all: all.map(choice), scoped: session.scopedModels.map(({ model }) => choice(model)) };
  }

  async function selectModel({ sessionId, provider, id }: ModelSelection) {
    const { record, session } = selected(sessionId);
    if (record.shellRunning) throw new Error("Wait for the shell command to finish.");
    const model = session.modelRuntime.getModel(provider, id);
    if (!model) throw new Error(`Model ${provider}/${id} is not available.`);
    const pending = session.setModel(model, { persist: false });
    record.modelChanges.add(pending);
    try {
      await pending;
    } finally {
      record.modelChanges.delete(pending);
      publish();
    }
  }

  async function setScope({ sessionId, models, persist }: SessionModelScopeRequest) {
    const { record, session } = selected(sessionId);
    if (record.modelChanges.size || record.preflighting || record.stopping)
      throw new Error("Wait for the conversation to settle.");
    const pending = Promise.resolve().then(async () => {
      const available = await session.modelRuntime.getAvailable();
      if (selected(sessionId).record !== record)
        throw new Error("The conversation changed while loading models.");
      const scoped: Array<(typeof session.scopedModels)[number]> = [];
      const seen = new Set<string>();
      for (const reference of models ?? []) {
        const key = `${reference.provider}\0${reference.id}`;
        if (seen.has(key)) throw new Error("A scoped model was selected more than once.");
        seen.add(key);
        const model = available.find(
          (item) => item.provider === reference.provider && item.id === reference.id,
        );
        if (!model)
          throw new Error(`Model ${reference.provider}/${reference.id} is not available.`);
        const prior = session.scopedModels.find(
          (item) => item.model.provider === reference.provider && item.model.id === reference.id,
        );
        scoped.push({
          model,
          ...(prior?.thinkingLevel ? { thinkingLevel: prior.thinkingLevel } : {}),
        });
      }
      const allSelected = models === null || scoped.length === available.length;
      if (persist) {
        // A new manager reads the current file. Pi silently skips saving while a manager holds a
        // load error, and reloading the session's manager would replace its running settings.
        const settings = SettingsManager.create(record.manager.getCwd(), getAgentDir(), {
          projectTrusted: session.settingsManager.isProjectTrusted(),
        });
        const failed = "Could not save Pi's model scope. Check settings before retrying.";
        if (settings.drainErrors().some(({ scope }) => scope === "global")) throw new Error(failed);
        settings.setEnabledModels(
          allSelected
            ? undefined
            : scoped.map(
                ({ model, thinkingLevel }) =>
                  `${model.provider}/${model.id}${thinkingLevel ? `:${thinkingLevel}` : ""}`,
              ),
        );
        await settings.flush();
        if (settings.drainErrors().length) throw new Error(failed);
      }
      session.setScopedModels(allSelected ? [] : scoped);
      publish();
    });
    record.modelChanges.add(pending);
    try {
      await pending;
    } finally {
      record.modelChanges.delete(pending);
      publish();
    }
  }

  function selectThinking({ sessionId, level }: ThinkingSelection) {
    const { record, session } = selected(sessionId);
    if (record.shellRunning) throw new Error("Wait for the shell command to finish.");
    session.setThinkingLevel(level, { persist: false });
    publish();
    return { level: session.thinkingLevel };
  }

  function cycleThinking(sessionId: string) {
    const { record, session } = selected(sessionId);
    if (record.shellRunning) throw new Error("Wait for the shell command to finish.");
    const level = session.cycleThinkingLevel({ persist: false });
    publish();
    return { level: level ?? null };
  }

  return { catalog, setScope, selectModel, selectThinking, cycleThinking, withDefaultsRuntime };
}
