// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { acknowledgeQueueRecall, claimQueueRecall } from "./conversation";
import { useQueueRecalls } from "./use-queue-recalls";
import { setRemoteController, setRemoteMode } from "../platform/http";

vi.mock("./conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  claimQueueRecall: vi.fn(async () => "claimed"),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Session = NonNullable<ConversationState["session"]>;
const session: Session = {
  sessionId: "session",
  cwd: "C:\\project",
  sessionFile: "C:\\session.jsonl",
  status: "ready",
  idle: false,
  inputs: [],
  diagnostics: [],
  entries: [],
  recalls: [],
};
const receipt = { id: "receipt", steering: ["queued"], followUp: [], uncertain: false };
let root: Root | undefined;
let container: HTMLDivElement | undefined;
let waitForReceipt: (sessionId: string, id: string) => Promise<void>;
let control: ReturnType<typeof useQueueRecalls>;
const restore = vi.fn(async () => {});
const flush = vi.fn(async () => {});

function Harness({ current, paused }: { current: Session | null; paused: boolean }) {
  const recalls = useQueueRecalls(current, paused, restore, flush);
  useEffect(() => {
    control = recalls;
    waitForReceipt = recalls.waitForReceipt;
  }, [recalls]);
  return null;
}

async function render(current: Session | null, paused = false) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () => root?.render(<Harness current={current} paused={paused} />));
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
});

it("waits for the exact recall to be applied, saved and acknowledged even if it arrives first", async () => {
  let release!: () => void;
  vi.mocked(acknowledgeQueueRecall).mockReturnValue(new Promise((resolve) => (release = resolve)));
  await render(session);
  await render({ ...session, recalls: [receipt] });
  let finished = false;
  const pending = waitForReceipt("session", "receipt").then(() => {
    finished = true;
  });
  expect(restore).toHaveBeenCalledOnce();
  expect(flush).toHaveBeenCalledOnce();
  expect(finished).toBe(false);
  await act(async () => release());
  await pending;
  expect(finished).toBe(true);
  await expect(waitForReceipt("session", "receipt")).resolves.toBeUndefined();
});

it("rejects uncertain or failed recalls instead of allowing navigation", async () => {
  await render(session);
  const uncertain = waitForReceipt("session", "receipt");
  const assertion = expect(uncertain).rejects.toThrow(/review|uncertain/i);
  await render({ ...session, recalls: [{ ...receipt, uncertain: true }] });
  await assertion;
  expect(restore).not.toHaveBeenCalled();
});

it("rejects a pending wait when the session changes or recall is paused", async () => {
  await render(session);
  const pending = waitForReceipt("session", "receipt");
  const assertion = expect(pending).rejects.toThrow(/session|unavailable/i);
  await render(null);
  await assertion;
  await expect(waitForReceipt("session", "receipt")).rejects.toThrow(/session/i);
  await render(session, true);
  await expect(waitForReceipt("session", "receipt")).rejects.toThrow(/unavailable/i);
});

it("reports save or acknowledgement failures without losing recovery", async () => {
  vi.mocked(acknowledgeQueueRecall).mockRejectedValue(new Error("Connection lost"));
  await render(session);
  const pending = waitForReceipt("session", "receipt");
  const assertion = expect(pending).rejects.toThrow("Connection lost");
  await render({ ...session, recalls: [receipt] });
  await assertion;
  await expect(waitForReceipt("session", "receipt")).rejects.toThrow("Connection lost");
});

it("does not mistake an existing unreviewed receipt for a completed recall", async () => {
  await render({ ...session, recalls: [receipt] });
  await expect(waitForReceipt("session", "receipt")).rejects.toThrow(/review/i);
  expect(restore).not.toHaveBeenCalled();
});

it("does not restore the same shared recall into both frontend drafts", async () => {
  const first = vi.fn(async () => {});
  const second = vi.fn(async () => {});
  function Pair({ current }: { current: Session }) {
    useQueueRecalls(current, false, first, flush);
    useQueueRecalls(current, false, second, flush);
    return null;
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(acknowledgeQueueRecall).mockResolvedValue();
  vi.mocked(claimQueueRecall).mockResolvedValueOnce("claimed").mockResolvedValueOnce("other");
  await act(async () => root?.render(<Pair current={session} />));
  await act(async () => root?.render(<Pair current={{ ...session, recalls: [receipt] }} />));
  expect(first.mock.calls.length + second.mock.calls.length).toBe(1);
});

it("requires explicit review after the initiating frontend disconnects", async () => {
  vi.mocked(claimQueueRecall).mockResolvedValueOnce("review").mockResolvedValueOnce("claimed");
  await render(session);
  await render({ ...session, recalls: [receipt] });
  expect(restore).not.toHaveBeenCalled();
  expect(control.review).toHaveLength(1);
  await act(async () => control.resolve(control.review[0]!, true, true));
  expect(claimQueueRecall).toHaveBeenNthCalledWith(1, "session", "receipt", false);
  expect(claimQueueRecall).toHaveBeenNthCalledWith(2, "session", "receipt", true);
  expect(restore).toHaveBeenCalledOnce();
  expect(acknowledgeQueueRecall).toHaveBeenCalledOnce();
});

it("does not restore after the connection changes while a claim is pending", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  let release!: (status: "claimed") => void;
  vi.mocked(claimQueueRecall).mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
  await render(session);
  await render({ ...session, recalls: [receipt] });
  setRemoteController("second");
  await act(async () => release("claimed"));
  expect(restore).not.toHaveBeenCalled();
  expect(acknowledgeQueueRecall).not.toHaveBeenCalled();
  expect(control.error).toMatch(/interrupted/i);
});

it("removes recovery offered by another frontend when the receipt is acknowledged", async () => {
  vi.mocked(claimQueueRecall).mockResolvedValueOnce("other");
  await render(session);
  await render({ ...session, recalls: [receipt] });
  expect(control.review).toHaveLength(1);
  await render(session);
  expect(control.review).toHaveLength(0);
  expect(restore).not.toHaveBeenCalled();
});
