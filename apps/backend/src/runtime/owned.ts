import type { Readable } from "node:stream";
import type { BackendControl, ClassifiedFeedback, ParentControl } from "contracts";
import { readParentControls } from "../control/messages";
import {
  credentialSettlementMessage,
  CredentialSettlementError,
} from "../pi/conversation/lifecycle/conversation-runtime";
import { BackendRuntimeError, BackendStartupError } from "./startup";
import { boundedQuitState } from "./quit-state";

type Start = Extract<ParentControl, { type: "start" }>;
type Runtime = {
  endpoint: string;
  debug: boolean;
  feedbackMute: () => { soundMuted: boolean; progressSpeechMuted: boolean };
  beginDeletion: (request: {
    cwd: string;
    sessionFile: string;
    sessionId: string;
    token?: string;
  }) => string | Promise<string>;
  finishDeletion: (token: string, deleted: boolean) => void | Promise<void>;
  prepareQuit: () => Promise<Omit<Extract<BackendControl, { type: "quit-state" }>, "type">>;
  cancelQuit: () => void;
  close: () => Promise<void>;
};

export async function runOwnedBackend(options: {
  input: Readable;
  holdOwner: () => { close: () => void };
  send: (message: BackendControl) => Promise<void>;
  start: (
    request: Start,
    signal: AbortSignal,
    report: (error: Error) => void,
    setNativeDebug: (debug: boolean) => Promise<void>,
    onFeedback: (event: ClassifiedFeedback) => void,
    remote?: undefined,
    onLocalNetworkStatus?: (status: { active: boolean; error?: string }) => void,
    onSessionName?: (sessionId: string, name?: string) => void,
  ) => Promise<Runtime>;
}) {
  const owner = options.holdOwner();
  const abort = new AbortController();
  const reports = new Set<Promise<void>>();
  let runtime: Runtime | undefined;
  let startTask: Promise<void> | undefined;
  let failure: unknown;
  let retainOwner = false;
  let feedbackEnabled = false;
  let ready = false;
  let networkReady = false;
  let networkStatus: { active: boolean; error?: string } | undefined;
  const sessionNames = new Map<string, string>();
  let feedbackWrites = Promise.resolve();
  let nameSyncFailed = false;

  function fail(error: unknown) {
    const reason = error instanceof Error ? error : new Error(String(error));
    failure ??= reason;
    if (!abort.signal.aborted) abort.abort(reason);
    options.input.destroy();
  }

  function report(error: Error) {
    const credentialFailure =
      error instanceof CredentialSettlementError ||
      (error instanceof AggregateError &&
        error.errors.some((entry) => entry instanceof CredentialSettlementError));
    const task = Promise.resolve()
      .then(() =>
        options.send({
          type: "backend-failure",
          message: credentialFailure
            ? credentialSettlementMessage
            : error instanceof BackendRuntimeError
              ? error.message
              : "A backend operation failed.",
        }),
      )
      .catch(fail);
    reports.add(task);
    void task.then(() => reports.delete(task));
  }

  function publishNetworkStatus(status: { active: boolean; error?: string }) {
    networkStatus = status;
    if (!networkReady || abort.signal.aborted) return;
    const task = options.send({ type: "local-network-status", ...status }).catch(fail);
    reports.add(task);
    void task.then(() => reports.delete(task));
  }

  function sendFeedback(message: BackendControl) {
    const task = feedbackWrites
      .then(() => {
        if (!nameSyncFailed) return options.send(message);
      })
      .catch((error: unknown) => {
        if (message.type === "conversation-feedback") {
          report(new BackendRuntimeError("native-feedback", error));
        } else {
          nameSyncFailed = true;
          fail(new Error("Cannot synchronize local session names.", { cause: error }));
        }
      });
    feedbackWrites = task;
    reports.add(task);
    void task.then(() => reports.delete(task));
    return task;
  }

  async function begin(request: Start) {
    try {
      runtime = await options.start(
        request,
        abort.signal,
        report,
        (debug) => options.send({ type: "log-level", debug }),
        (feedback) => {
          if (!feedbackEnabled || abort.signal.aborted) return;
          void sendFeedback({ type: "conversation-feedback", feedback });
        },
        undefined,
        publishNetworkStatus,
        (sessionId, name) => {
          if (name) sessionNames.set(sessionId, name);
          else sessionNames.delete(sessionId);
          if (!feedbackEnabled || abort.signal.aborted) return;
          void sendFeedback({
            type: "conversation-session-name",
            sessionId,
            ...(name && { name }),
          });
        },
      );
      if (abort.signal.aborted) return;
      await options.send({ type: "log-level", debug: runtime.debug });
      if (abort.signal.aborted) return;
      ready = true;
      await options.send({ type: "ready", protocolVersion: 1, endpoint: runtime.endpoint });
      networkReady = true;
      if (networkStatus) publishNetworkStatus(networkStatus);
    } catch (error) {
      if (error === abort.signal.reason) return;
      if (error instanceof AggregateError) retainOwner = true;
      if (!abort.signal.aborted) {
        const message: BackendControl =
          error instanceof BackendStartupError
            ? {
                type: "startup-failure",
                kind: error.kind,
                message: error.message,
                ...(error.path ? { path: error.path } : {}),
              }
            : { type: "startup-failure", kind: "control", message: "Backend startup failed." };
        try {
          await options.send(message);
        } catch (sendError) {
          failure = new AggregateError([error, sendError], "Cannot report backend startup failure");
        }
      }
      fail(error);
    }
  }

  try {
    await options.send({ type: "owner-held" });
    for await (const message of readParentControls(options.input)) {
      if (message.type === "start") {
        if (startTask) throw new Error("Backend received more than one start request");
        startTask = begin(message);
      } else if (message.type === "enable-conversation-feedback") {
        if (!ready || !runtime) throw new Error("Cannot enable backend feedback before readiness");
        for (const [sessionId, name] of sessionNames) {
          void sendFeedback({ type: "conversation-session-name", sessionId, name });
        }
        const enabled = sendFeedback({
          type: "conversation-feedback-enabled",
          ...runtime.feedbackMute(),
        });
        feedbackEnabled = true;
        await enabled;
        abort.signal.throwIfAborted();
      } else if (message.type === "prepare-quit") {
        if (!runtime) throw new Error("Backend is not ready to check Quit");
        await options.send(
          boundedQuitState({ type: "quit-state", ...(await runtime.prepareQuit()) }),
        );
      } else if (message.type === "cancel-quit") {
        if (!runtime) throw new Error("Backend is not ready to cancel Quit");
        runtime.cancelQuit();
        await options.send({ type: "quit-canceled" });
      } else if (message.type === "begin-session-deletion") {
        if (!runtime) throw new Error("Backend is not ready to prepare deletion");
        let result: Extract<BackendControl, { type: "session-deletion-begun" }>["result"];
        try {
          result = { status: "ready", token: await runtime.beginDeletion(message) };
        } catch (error) {
          result = {
            status: "error",
            message:
              error instanceof Error && error.message
                ? error.message
                : "Cannot prepare session deletion.",
          };
        }
        await options.send({
          type: "session-deletion-begun",
          requestId: message.requestId,
          result,
        });
      } else if (message.type === "finish-session-deletion") {
        if (!runtime) throw new Error("Backend is not ready to finish deletion");
        let result: Extract<BackendControl, { type: "session-deletion-finished" }>["result"];
        try {
          await runtime.finishDeletion(message.token, message.deleted === true);
          result = { status: "finished" };
        } catch (error) {
          result = {
            status: "error",
            message:
              error instanceof Error && error.message
                ? error.message
                : "Cannot finish session deletion.",
          };
        }
        await options.send({
          type: "session-deletion-finished",
          requestId: message.requestId,
          result,
        });
      } else {
        abort.abort(new Error("Backend shutdown requested"));
        break;
      }
    }
  } catch (error) {
    fail(error);
  } finally {
    if (!abort.signal.aborted) abort.abort(new Error("Native owner disconnected"));
    if (startTask) await startTask;
    if (runtime) {
      try {
        await runtime.close();
      } catch (error) {
        retainOwner = true;
        report(error instanceof Error ? error : new Error(String(error)));
        failure ??= error;
      }
    }
    while (reports.size) await Promise.all(reports);
    if (!retainOwner) {
      try {
        owner.close();
      } catch (error) {
        failure = failure
          ? new AggregateError([failure, error], "Backend and owner shutdown failed")
          : error;
      }
    }
  }
  if (failure !== undefined) throw failure;
}
