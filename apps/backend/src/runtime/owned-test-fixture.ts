import { PassThrough } from "node:stream";
import type {
  BackendControl,
  ClassifiedFeedback,
  ClassifiedConversationFeedback,
  ParentControl,
} from "contracts";
import { encodeFrame } from "../control/frame";
import { runOwnedBackend } from "./owned";

export const start: Extract<ParentControl, { type: "start" }> = {
  type: "start",
  dataRoot: "data",
  runDirectory: "logs",
  runId: "run",
  soundsDirectory: "sounds",
  appVersion: "0.1.0",
};
export const idleQuit = {
  feedbackMute: () => ({ soundMuted: false, progressSpeechMuted: false }),
  prepareQuit: async () => ({ sessions: [], drafts: { status: "ready" as const } }),
  cancelQuit: () => {},
  beginDeletion: () => {
    throw new Error("Unexpected session deletion");
  },
  finishDeletion: () => {
    throw new Error("Unexpected session deletion");
  },
};

export function frame(message: unknown) {
  return encodeFrame(new TextEncoder().encode(JSON.stringify(message)));
}

export function fixture(
  startBackend: Parameters<typeof runOwnedBackend>[0]["start"],
  onSend?: (message: BackendControl) => void | Promise<void>,
) {
  const input = new PassThrough();
  const sent: BackendControl[] = [];
  const ready = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  let ownerClosed = false;
  const running = runOwnedBackend({
    input,
    holdOwner: () => ({
      close: () => {
        ownerClosed = true;
      },
    }),
    async send(message) {
      const sending = onSend?.(message);
      if (sending) await sending;
      sent.push(message);
      if (message.type === "owner-held") held.resolve();
      if (message.type === "ready") ready.resolve();
    },
    start: startBackend,
  });
  return {
    input,
    sent,
    ready: ready.promise,
    held: held.promise,
    running,
    ownerClosed: () => ownerClosed,
  };
}

export function feedbackFixture(
  onSend?: (message: BackendControl) => void | Promise<void>,
  mute = { soundMuted: false, progressSpeechMuted: false },
) {
  let publish: ((event: ClassifiedFeedback) => void) | undefined;
  let publishName: ((sessionId: string, name?: string) => void) | undefined;
  const enabled = Promise.withResolvers<void>();
  const test = fixture(
    async (_request, _signal, _report, _debug, onFeedback, _remote, _status, onSessionName) => {
      publish = onFeedback;
      publishName = onSessionName;
      return {
        ...idleQuit,
        feedbackMute: () => mute,
        endpoint: "http://127.0.0.1:42",
        debug: false,
        async close() {},
      };
    },
    async (message) => {
      await onSend?.(message);
      if (message.type === "conversation-feedback-enabled") enabled.resolve();
    },
  );
  return {
    ...test,
    publish(event: ClassifiedFeedback) {
      if (!publish) throw new Error("Missing feedback callback");
      publish(event);
    },
    publishName(sessionId: string, name?: string) {
      if (!publishName) throw new Error("Missing session name callback");
      publishName(sessionId, name);
    },
    async enable() {
      test.input.write(frame({ type: "enable-conversation-feedback" }));
      await enabled.promise;
    },
  };
}

export const feedback: ClassifiedConversationFeedback = {
  kind: "completion",
  sessionId: "session",
  message: "Response finished.",
  completion: true,
  speech: true,
  sound: true,
  soundOrder: "sound-first",
  soundTheme: "",
};
