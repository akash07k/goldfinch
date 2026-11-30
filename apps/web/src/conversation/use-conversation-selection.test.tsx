// @vitest-environment happy-dom
import { act, useEffect, useState } from "react";
import { createDraftRoot as createRoot, type DraftTestRoot } from "../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { ConversationSelection } from "contracts";
import { loadConversationSelection, openConversation } from "./conversation";
import { setRemoteController, setRemoteMode } from "../platform/http";
import { useConversationSelection } from "./use-conversation-selection";

vi.mock("./conversation", () => ({
  loadConversationSelection: vi.fn(),
  openConversation: vi.fn(),
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const first: ConversationSelection = {
  cwd: "/first",
  sessionFile: "/first.jsonl",
  persistence: "persisted",
  draft: "first draft",
};
const second: ConversationSelection = {
  cwd: "/second",
  sessionFile: "/second.jsonl",
  persistence: "persisted",
  draft: "second draft",
};
let root: DraftTestRoot | undefined;
let container: HTMLDivElement | undefined;

function Harness({
  connected,
  initial = first,
  flushDraft,
}: {
  connected: boolean;
  initial?: ConversationSelection;
  flushDraft?: () => Promise<void>;
}) {
  const [usable, setUsable] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { selection, drafts, select } = useConversationSelection(
    connected,
    setUsable,
    setLoading,
    setError,
    true,
    flushDraft,
  );
  useEffect(() => select(initial), [initial, select]);
  return <p>{JSON.stringify({ selection, drafts, usable, loading, error })}</p>;
}

async function render(connected: boolean, initial = first, flushDraft?: () => Promise<void>) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container, [initial]);
  }
  await act(async () =>
    root?.render(<Harness connected={connected} initial={initial} flushDraft={flushDraft} />),
  );
}

function state(): {
  selection: ConversationSelection;
  drafts: ConversationSelection[];
  usable: boolean;
  error: string;
} {
  return JSON.parse(container?.textContent ?? "");
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
});

it("reopens its own selection when another frontend selected a different session", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  await render(true);
  setRemoteController(undefined);
  await render(false);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(second).mockResolvedValueOnce(first);
  vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "first" });
  setRemoteController("second");
  await render(true);
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(state().usable).toBe(true));
  expect(state().selection).toEqual(first);
  expect(state().drafts).toEqual([first]);
  expect(state().usable).toBe(true);
});

it("ignores an old selection response after controller ownership changes again", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  await render(true);
  setRemoteController(undefined);
  await render(false);
  let resolve!: (selection: ConversationSelection) => void;
  vi.mocked(loadConversationSelection)
    .mockReturnValueOnce(new Promise((done) => (resolve = done)))
    .mockResolvedValueOnce({ ...first, draft: "latest" });
  setRemoteController("second");
  await render(true);
  setRemoteController(undefined);
  await render(false);
  setRemoteController("third");
  await render(true);
  await vi.waitFor(() => expect(state().selection.draft).toBe("latest"));
  await act(async () => resolve(second));
  expect(state().selection.draft).toBe("latest");
  expect(state().drafts).toEqual([{ ...first, draft: "latest" }]);
});

it("reconciles an existing draft when its first connection arrives", async () => {
  setRemoteMode(true);
  await render(false);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce({ ...first, draft: "backend" });
  setRemoteController("first");
  await render(true);
  await vi.waitFor(() => expect(state().selection.draft).toBe("backend"));
});

it("reopens its previous selection when the backend has restarted", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  await render(true);
  setRemoteController(undefined);
  await render(false);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(null).mockResolvedValueOnce(first);
  vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "first" });
  setRemoteController("second");
  await render(true);
  await vi.waitFor(() =>
    expect(openConversation).toHaveBeenCalledWith({
      cwd: first.cwd,
      sessionFile: first.sessionFile,
    }),
  );
  await vi.waitFor(() => expect(state().usable).toBe(true));
  expect(state().selection).toEqual(first);
});

it("preserves the previous selection and reports an unavailable session", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  await render(true);
  setRemoteController(undefined);
  await render(false);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(null);
  vi.mocked(openConversation).mockRejectedValueOnce(new Error("Session history is unavailable."));
  setRemoteController("second");
  await render(true);
  await vi.waitFor(() => expect(state().error).toContain("Session history is unavailable."));
  expect(state().selection).toEqual(first);
  expect(state().drafts).toEqual([first]);
  expect(state().usable).toBe(false);
});

it("rejects a different session returned after reconnect restoration", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  await render(true);
  setRemoteController(undefined);
  await render(false);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(null).mockResolvedValueOnce(second);
  vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "first" });
  setRemoteController("second");
  await render(true);
  await vi.waitFor(() => expect(state().error).toContain("A different conversation"));
  expect(state().selection).toEqual(first);
  expect(state().usable).toBe(false);
});

it("does not reopen from a stale selection response after controller replacement", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  await render(true);
  setRemoteController(undefined);
  await render(false);
  let resolve!: (selection: ConversationSelection | null) => void;
  vi.mocked(loadConversationSelection)
    .mockReturnValueOnce(new Promise((done) => (resolve = done)))
    .mockResolvedValueOnce(first);
  setRemoteController("second");
  await render(true);
  setRemoteController(undefined);
  await render(false);
  setRemoteController("third");
  await render(true);
  await vi.waitFor(() => expect(state().usable).toBe(true));
  await act(async () => resolve(null));
  expect(openConversation).not.toHaveBeenCalled();
  expect(state().selection).toEqual(first);
});

it("retains its unsent selection when another frontend selected a different session", async () => {
  const unsent = { ...first, persistence: "unpersisted" as const };
  setRemoteMode(true);
  setRemoteController("first");
  await render(true, unsent);
  setRemoteController(undefined);
  await render(false, unsent);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(second).mockResolvedValueOnce(unsent);
  vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "first" });
  setRemoteController("second");
  await render(true, unsent);
  await vi.waitFor(() => expect(openConversation).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(state().usable).toBe(true));
  expect(state().selection).toEqual(unsent);
  expect(state().drafts).toEqual([unsent]);
});

it("moves an unsent draft when reopening gives its session a new identity", async () => {
  const unsent = { ...first, persistence: "unpersisted" as const };
  const reopened = { ...unsent, sessionFile: "/new.jsonl", persistence: "uncertain" as const };
  setRemoteMode(true);
  setRemoteController("first");
  await render(true, unsent);
  setRemoteController(undefined);
  await render(false, unsent);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(null).mockResolvedValueOnce(reopened);
  vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "new" });
  setRemoteController("second");
  await render(true, unsent);
  await vi.waitFor(() => expect(state().selection).toEqual(reopened));
  expect(state().drafts).toEqual([unsent, reopened]);
  expect(root!.store.load(reopened.sessionFile)?.draft).toBe("first draft");
  expect(root!.store.load(unsent.sessionFile)?.draft).toBe("first draft");
});

it("keeps both drafts when a reopened session identity already has local text", async () => {
  const unsent = { ...first, persistence: "unpersisted" as const };
  const reopened = { ...unsent, sessionFile: "/new.jsonl", persistence: "uncertain" as const };
  setRemoteMode(true);
  setRemoteController("first");
  await render(true, unsent);
  root!.store.save({ ...reopened, draft: "another draft" });
  setRemoteController(undefined);
  await render(false, unsent);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(null).mockResolvedValueOnce(reopened);
  vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "new" });
  setRemoteController("second");
  await render(true, unsent);
  await vi.waitFor(() => expect(state().error).toContain("already has a draft"));
  expect(root!.store.load(unsent.sessionFile)?.draft).toBe("first draft");
  expect(root!.store.load(reopened.sessionFile)?.draft).toBe("another draft");
  expect(state().selection).toEqual(unsent);
});

it("preserves the original editor when its draft cannot be saved before replacement", async () => {
  const unsent = { ...first, persistence: "unpersisted" as const };
  const reopened = { ...unsent, sessionFile: "/new.jsonl", persistence: "uncertain" as const };
  const flushDraft = vi.fn().mockRejectedValue(new Error("Storage full"));
  setRemoteMode(true);
  setRemoteController("first");
  await render(true, unsent, flushDraft);
  setRemoteController(undefined);
  await render(false, unsent, flushDraft);
  vi.mocked(loadConversationSelection).mockResolvedValueOnce(null).mockResolvedValueOnce(reopened);
  vi.mocked(openConversation).mockResolvedValueOnce({ sessionId: "new" });
  setRemoteController("second");
  await render(true, unsent, flushDraft);
  await vi.waitFor(() => expect(state().error).toContain("Storage full"));
  expect(flushDraft).toHaveBeenCalledOnce();
  expect(state().selection).toEqual(unsent);
  expect(root!.store.load(reopened.sessionFile)).toBeNull();
  expect(root!.store.load(unsent.sessionFile)?.draft).toBe("first draft");
});
