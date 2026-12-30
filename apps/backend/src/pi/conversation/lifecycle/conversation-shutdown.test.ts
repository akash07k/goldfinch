import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type AgentSession,
  ProjectTrustStore,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { startPiSession } from "../../sessions/session";
import { releaseConversationRuntime, stopConversationRuntime } from "./conversation-stop";
import { createInputRequests } from "../../extensions/input";
import { createExtensionText } from "../../extensions/extension-ui";
import { createQueueRecalls } from "../messaging/queue/queue-recall";
import { flushCompactionQueue } from "../messaging/queue/compaction-queue";
import { createCommandServices } from "../messaging/conversation-commands";
import { conversationHistory } from "../history/conversation-history";
import { conversationModels } from "../models/conversation-models";
import { createProviderDefaults } from "../../providers/settings/defaults/provider-defaults";
import type { ConversationRuntime } from "./conversation-runtime";
import { cleanupFixtures, fixture } from "../../test-fixture";
import { within } from "../../../test-support/wait";

afterEach(cleanupFixtures);

function runtime(manager: SessionManager, session?: AgentSession): ConversationRuntime {
  return {
    manager,
    inputs: createInputRequests(manager.getSessionId(), () => {}),
    interruptedToolCalls: new Set(),
    extensionText: createExtensionText(() => {}),
    historyRevision: () => "fixture",
    status: session ? "ready" : "starting",
    diagnostics: [],
    session,
    submissions: new Set(),
    modelChanges: new Set(),
    operations: new Set(),
    preflighting: false,
    navigating: false,
    stopping: false,
    compacting: false,
    compactionMessages: [],
    existedAtOpen: false,
    sessionFileAtOpen: manager.getSessionFile(),
  };
}

it("applies safe settings only to the selected idle conversation", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const otherManager = SessionManager.inMemory(cwd);
  const other = await startPiSession({
    sessionManager: otherManager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!other) throw new Error("Other session was unexpectedly canceled");
  const record = runtime(manager, result.session);
  const otherRecord = runtime(otherManager, other.session);
  const models = conversationModels(
    () => record,
    new Map([
      [manager.getSessionId(), record],
      [otherManager.getSessionId(), otherRecord],
    ]),
    () => {},
    () => {},
  );
  const settings = createProviderDefaults(result.session.modelRuntime, agentDir).settings;
  const target = {
    scope: "project" as const,
    project: { kind: "selected" as const, sessionId: manager.getSessionId() },
  };
  const load = { action: "load" as const, target, field: "steeringMode" as const };
  try {
    await models.withDefaultsRuntime(cwd, manager.getSessionId(), async (context) => {
      if (!context) throw new Error("Missing session context");
      const state = await settings.load(load, cwd, context);
      const saved = await settings.save(
        {
          ...load,
          action: "save",
          revisions: state.revisions,
          projectTrust: state.projectTrust,
          value: "all",
        },
        cwd,
        () => {},
        context,
      );
      expect(saved.application).toBe("applied");
      expect(result.session.steeringMode).toBe("all");
      expect(result.session.followUpMode).toBe("one-at-a-time");
      expect(other.session.steeringMode).toBe("one-at-a-time");
      const followLoad = { action: "load" as const, target, field: "followUpMode" as const };
      const followState = await settings.load(followLoad, cwd, context);
      expect(
        (
          await settings.save(
            {
              ...followLoad,
              action: "save",
              revisions: followState.revisions,
              projectTrust: followState.projectTrust,
              value: "all",
            },
            cwd,
            () => {},
            context,
          )
        ).application,
      ).toBe("applied");
      expect(result.session.followUpMode).toBe("all");
      expect(other.session.followUpMode).toBe("one-at-a-time");
      const imageLoad = { action: "load" as const, target, field: "images.blockImages" as const };
      const imageState = await settings.load(imageLoad, cwd, context);
      const imageSave = {
        ...imageLoad,
        action: "save" as const,
        revisions: imageState.revisions,
        projectTrust: imageState.projectTrust,
        value: true,
      };
      expect((await settings.save(imageSave, cwd, () => {}, context)).application).toBe("applied");
      expect(result.session.settingsManager.getBlockImages()).toBe(true);
      expect(other.session.settingsManager.getBlockImages()).toBe(false);
      expect(result.session.settingsManager.getImageAutoResize()).toBe(true);
      const imageSaved = await settings.load(imageLoad, cwd, context);
      expect(
        (
          await settings.save(
            { ...imageSave, revisions: imageSaved.revisions, value: null },
            cwd,
            () => {},
            context,
          )
        ).application,
      ).toBe("applied");
      expect(result.session.settingsManager.getBlockImages()).toBe(false);
      record.preflighting = true;
      const imageCleared = await settings.load(imageLoad, cwd, context);
      expect(
        (
          await settings.save(
            { ...imageSave, revisions: imageCleared.revisions },
            cwd,
            () => {},
            context,
          )
        ).application,
      ).toBe("reopen");
      expect(result.session.settingsManager.getBlockImages()).toBe(false);
      const currentAfterImage = await settings.load(load, cwd, context);
      const busy = await settings.save(
        {
          ...load,
          action: "save",
          revisions: currentAfterImage.revisions,
          projectTrust: currentAfterImage.projectTrust,
          value: "one-at-a-time",
        },
        cwd,
        () => {},
        context,
      );
      expect(busy.application).toBe("reopen");
      expect(result.session.steeringMode).toBe("all");
    });
  } finally {
    record.preflighting = false;
    await releaseConversationRuntime(record);
    await releaseConversationRuntime(otherRecord);
  }
});

it("keeps a defaults model check alive through quit and blocks concurrent reload", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const record = runtime(manager, result.session);
  const retained = new Map([[manager.getSessionId(), record]]);
  const models = conversationModels(
    () => record,
    retained,
    () => {},
    () => {},
  );
  const commands = createCommandServices(
    retained,
    () => {},
    () => {},
    () => false,
    () => {},
    () => {},
  );
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const disposed = spyOn(result.session, "dispose");
  const pending = models.withDefaultsRuntime(cwd, manager.getSessionId(), async (context) => {
    expect(context?.runtime).toBe(result.session.modelRuntime);
    entered.resolve();
    await finish.promise;
    context?.assertValid();
  });
  const outcome = pending.then(
    () => undefined,
    (error: unknown) => error,
  );
  let release: Promise<unknown> | undefined;
  try {
    await entered.promise;
    await rejects(commands.reload(manager.getSessionId()), /activity/);
    release = releaseConversationRuntime(record);
    await Bun.sleep(20);
    expect(disposed).not.toHaveBeenCalled();
    finish.resolve();
    expect(await outcome).toBeInstanceOf(Error);
    await release;
    expect(disposed).toHaveBeenCalledTimes(1);
  } finally {
    finish.resolve();
    await (release ?? releaseConversationRuntime(record));
    disposed.mockRestore();
  }
});

it("shares an in-flight shutdown and captures Pi's reported handler errors", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  Reflect.set(globalThis, "__goldfinchShutdownFixture", {
    entered: () => {
      calls++;
      entered.resolve();
    },
    wait: release.promise,
  });

  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_shutdown", async () => {
      globalThis.__goldfinchShutdownFixture.entered();
      await globalThis.__goldfinchShutdownFixture.wait;
      throw new Error("fixture shutdown failure");
    });`,
  );
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const record = runtime(manager, result.session);
  const first = releaseConversationRuntime(record);
  try {
    await within(entered.promise, "the shutdown handler to start");
    const second = releaseConversationRuntime(record);
    expect(second).toBe(first);
    expect(calls).toBe(1);
    release.resolve();
    const errors = await first;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      event: "session_shutdown",
      error: "fixture shutdown failure",
    });
  } finally {
    release.resolve();
    try {
      await first;
    } finally {
      Reflect.deleteProperty(globalThis, "__goldfinchShutdownFixture");
    }
  }
});

it("runs the shutdown hook after failed settled work and reports the work failure", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const hook = { calls: 0 };
  Reflect.set(globalThis, "__goldfinchShutdownWorkFixture", hook);
  await writeFile(
    join(cwd, ".pi", "extensions", "fixture.js"),
    `export default (pi) => pi.on("session_shutdown", () => {
      globalThis.__goldfinchShutdownWorkFixture.calls++;
    });`,
  );
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const record = runtime(manager, result.session);
  const work = Promise.withResolvers<void>();
  record.submissions.add(work.promise);
  const release = releaseConversationRuntime(record);
  const failure = new Error("Submission failed");
  work.reject(failure);
  try {
    await rejects(release, (error) => error === failure);
    expect(hook.calls).toBe(1);
  } finally {
    Reflect.deleteProperty(globalThis, "__goldfinchShutdownWorkFixture");
  }
});

it("does not run shutdown hooks if abort fails", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const failure = new Error("Abort failed");
  const abort = spyOn(result.session, "abort").mockRejectedValue(failure);
  const emit = spyOn(result.session.extensionRunner, "emit");
  try {
    await rejects(
      releaseConversationRuntime(runtime(manager, result.session)),
      (error) => error === failure,
    );
    expect(emit).not.toHaveBeenCalled();
  } finally {
    abort.mockRestore();
    emit.mockRestore();
  }
});

it("reports both a release failure and a usage persistence failure", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  manager.appendUsage("fixture", "fixture", "worker", {
    input: 1,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 1,
    cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
  });
  const file = manager.getSessionFile()!;
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, "unrelated history");
  const workFailure = new Error("Abort failed");
  const abort = spyOn(result.session, "abort").mockRejectedValue(workFailure);
  try {
    const error = await releaseConversationRuntime(runtime(manager, result.session)).catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toBe(workFailure);
    expect((error as AggregateError).errors[1]).toHaveProperty(
      "message",
      expect.stringMatching(/unexpected session file/),
    );
  } finally {
    abort.mockRestore();
  }
});

it("does not persist usage to a changed session file when release fails", async () => {
  const { root, cwd, agentDir } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const manager = SessionManager.create(cwd, join(root, "sessions"));
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const record = runtime(manager, result.session);
  const original = manager.getSessionFile()!;
  const changed = join(root, "changed", "session.jsonl");
  manager.appendUsage("fixture", "fixture", "worker", {
    input: 1,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 1,
    cost: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
  });
  const workFailure = new Error("Abort failed");
  const abort = spyOn(result.session, "abort").mockRejectedValue(workFailure);
  const sessionFile = spyOn(manager, "getSessionFile").mockReturnValue(changed);
  try {
    const error = await releaseConversationRuntime(record).catch((failure: unknown) => failure);
    expect(existsSync(changed)).toBe(false);
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors[0]).toBe(workFailure);
    expect((error as AggregateError).errors[1]).toHaveProperty(
      "message",
      expect.stringMatching(/session changed while it was open/i),
    );
    expect(existsSync(original)).toBe(false);
  } finally {
    abort.mockRestore();
    sessionFile.mockRestore();
  }
});

it("retains both a settled work failure and a shutdown hook failure", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const workFailure = new Error("Submission failed");
  const hookFailure = new Error("Shutdown emit failed");
  const emit = spyOn(result.session.extensionRunner, "emit").mockRejectedValue(hookFailure);
  const record = runtime(manager, result.session);
  const work = Promise.withResolvers<void>();
  record.submissions.add(work.promise);
  const release = releaseConversationRuntime(record);
  work.reject(workFailure);
  try {
    const failure = await release.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([workFailure, hookFailure]);
  } finally {
    emit.mockRestore();
  }
});

it("shares runtime release and waits for observed work before disposal", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const work = Promise.withResolvers<void>();
  const flush = Promise.withResolvers<void>();
  const record = runtime(manager, result.session);
  record.submissions.add(work.promise);
  record.compactionMessages.push({ text: "queued", mode: "steer" });
  const dispose = spyOn(result.session, "dispose");
  const recalls = createQueueRecalls(
    () => {
      throw new Error("Unexpected queue recall");
    },
    () => {},
  );
  const stop = stopConversationRuntime(
    record,
    recalls,
    () => false,
    () => false,
    () => {},
  );
  const first = releaseConversationRuntime(record);
  try {
    flushCompactionQueue(
      record,
      false,
      recalls,
      () => false,
      () => {},
      () => {},
      () => {},
    );
    expect(record.compactionFlush).toBeUndefined();
    record.compactionFlush = flush.promise;
    const second = releaseConversationRuntime(record);
    expect(second).toBe(first);
    expect(record.stopping).toBe(true);
    const id = manager.getSessionId();
    const commands = createCommandServices(
      new Map([[id, record]]),
      () => {},
      () => {},
      () => false,
      () => {
        throw new Error("Unexpected export");
      },
      () => {
        throw new Error("Unexpected import");
      },
    );
    const models = conversationModels(
      () => record,
      new Map([[id, record]]),
      () => {},
      () => {},
    );
    const history = conversationHistory(
      new Map([[id, record]]),
      () => {},
      () => {},
      () => false,
      async () => undefined,
    );
    expect(() => commands.commands(id)).toThrow(/no longer selected or ready/i);
    expect(() => models.cycleThinking(id)).toThrow(/no longer selected or ready/i);
    expect(() => history.history(id)).toThrow(/no longer selected or ready/i);
    await Bun.sleep(20);
    expect(dispose).not.toHaveBeenCalled();
    work.resolve();
    await stop;
    expect(record.stopping).toBe(true);
    await Bun.sleep(20);
    expect(dispose).not.toHaveBeenCalled();
    expect(() =>
      stopConversationRuntime(
        record,
        recalls,
        () => false,
        () => false,
        () => {},
      ),
    ).toThrow(/closing/i);
    flush.resolve();
    expect(await first).toEqual([]);
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    work.resolve();
    flush.resolve();
    try {
      await first;
    } finally {
      dispose.mockRestore();
    }
  }
});

it("waits for a starting runtime before releasing its session", async () => {
  const { cwd, agentDir, manager } = await fixture();
  new ProjectTrustStore(agentDir).set(cwd, true);
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: { onError: () => {} },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  const opening = Promise.withResolvers<boolean>();
  const record = runtime(manager);
  record.opening = opening.promise;
  const dispose = spyOn(result.session, "dispose");
  const release = releaseConversationRuntime(record);
  try {
    const finished = await Promise.race([
      release.then(() => true),
      Bun.sleep(50).then(() => false),
    ]);
    expect(finished).toBe(false);
    expect(dispose).not.toHaveBeenCalled();
    record.session = result.session;
    opening.resolve(true);
    expect(await release).toEqual([]);
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    record.session = result.session;
    opening.resolve(true);
    await release;
    if (!dispose.mock.calls.length) result.session.dispose();
    dispose.mockRestore();
  }
});

it("reports a startup failure instead of treating the runtime as released", async () => {
  const { manager } = await fixture();
  const opening = Promise.withResolvers<boolean>();
  const record = runtime(manager);
  record.opening = opening.promise;
  const release = releaseConversationRuntime(record);
  opening.reject(new Error("Fixture startup failed"));
  record.opening = undefined;
  await rejects(release, /Fixture startup failed/);
});
