// @vitest-environment happy-dom
import { expect, it, vi } from "vite-plus/test";
import { registerDeletionDraft } from "../../sessions/recovery/deletion-draft";
import { memoryStorage } from "../../test-support/memory-storage";
import { createDraftCoordinator } from "./draft-coordination";
import { createLocalDrafts } from "./local-drafts";

const selection = {
  cwd: "C:\\project",
  sessionFile: "C:\\project\\one.jsonl",
  persistence: "unpersisted" as const,
  draft: "saved text",
};

function setup() {
  const storage = memoryStorage();
  const requester = createLocalDrafts(storage, "backend", "requester");
  const owner = createLocalDrafts(storage, "backend", "owner");
  const channel = `draft-test-${crypto.randomUUID()}`;
  const first = createDraftCoordinator(requester, "requester", new BroadcastChannel(channel));
  const second = createDraftCoordinator(owner, "owner", new BroadcastChannel(channel));
  owner.save(selection);
  return {
    requester,
    owner,
    first,
    second,
    close() {
      first.close();
      second.close();
    },
  };
}

it("coordinates deletion with the live owner and preserves unrelated drafts and attachments", async () => {
  const fixture = setup();
  const other = { ...selection, sessionFile: "C:\\project\\two.jsonl", draft: "other" };
  fixture.owner.save(other);
  let text = selection.draft;
  const attachments = ["image.png"];
  const release = vi.fn();
  const unregister = registerDeletionDraft(selection.sessionFile, {
    pause: () => release,
    settle: async () => ({ text, attachments }),
    discardSaved: () => {
      text = "";
    },
  });
  try {
    const capture = await fixture.first.capture("owner", selection);
    const prepared = await fixture.first.prepare(capture, new AbortController().signal);
    expect(fixture.owner.load(selection.sessionFile)?.draft).toBe(selection.draft);
    await prepared.commit();
    expect(fixture.owner.load(selection.sessionFile)).toBeNull();
    expect(fixture.owner.load(other.sessionFile)?.draft).toBe("other");
    expect(text).toBe("");
    expect(attachments).toEqual(["image.png"]);
    expect(release).toHaveBeenCalledOnce();
  } finally {
    unregister();
    fixture.close();
  }
});

it("rejects a draft changed and restored after the selected version was captured", async () => {
  const fixture = setup();
  try {
    const capture = await fixture.first.capture("owner", selection);
    fixture.owner.save({ ...selection, draft: "changed" });
    fixture.owner.save(selection);
    await expect(fixture.first.prepare(capture, new AbortController().signal)).rejects.toThrow(
      /changed/i,
    );
    expect(fixture.owner.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    fixture.close();
  }
});

it("can delete an owned saved draft with no open editor", async () => {
  const fixture = setup();
  try {
    const capture = await fixture.first.capture("owner", selection);
    const prepared = await fixture.first.prepare(capture, new AbortController().signal);
    await prepared.commit();
    expect(fixture.owner.load(selection.sessionFile)).toBeNull();
  } finally {
    fixture.close();
  }
});

it("rejects a captured version after the owning frontend restarts", async () => {
  const storage = memoryStorage();
  const owner = createLocalDrafts(storage, "backend", "owner");
  const requester = createLocalDrafts(storage, "backend", "requester");
  const channel = `draft-test-${crypto.randomUUID()}`;
  const first = createDraftCoordinator(requester, "requester", new BroadcastChannel(channel));
  const old = createDraftCoordinator(owner, "owner", new BroadcastChannel(channel));
  owner.save(selection);
  let replacement: ReturnType<typeof createDraftCoordinator> | undefined;
  try {
    const capture = await first.capture("owner", selection);
    old.close();
    replacement = createDraftCoordinator(owner, "owner", new BroadcastChannel(channel));
    await expect(first.prepare(capture, new AbortController().signal)).rejects.toThrow(/changed/i);
    expect(owner.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    first.close();
    old.close();
    replacement?.close();
  }
});

it("does not infer an unreachable owner's absence", async () => {
  const fixture = setup();
  vi.useFakeTimers();
  try {
    const result = fixture.first.capture("unknown", selection);
    const failure = expect(result).rejects.toThrow(/cannot reach/i);
    await vi.advanceTimersByTimeAsync(10_000);
    await failure;
    expect(fixture.owner.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    vi.useRealTimers();
    fixture.close();
  }
});

it("reports an unconfirmed outcome when the owner's deletion acknowledgment is lost", async () => {
  const storage = memoryStorage();
  const requester = createLocalDrafts(storage, "backend", "requester");
  const owner = createLocalDrafts(storage, "backend", "owner");
  const channel = `draft-test-${crypto.randomUUID()}`;
  const ownerChannel = new BroadcastChannel(channel);
  const post = ownerChannel.postMessage.bind(ownerChannel);
  let acknowledgeLost!: () => void;
  const lost = new Promise<void>((resolve) => {
    acknowledgeLost = resolve;
  });
  vi.spyOn(ownerChannel, "postMessage").mockImplementation((message: unknown) => {
    if (
      typeof message === "object" &&
      message !== null &&
      "kind" in message &&
      message.kind === "reply" &&
      "phase" in message &&
      message.phase === "commit"
    ) {
      acknowledgeLost();
      return;
    }
    post(message);
  });
  const first = createDraftCoordinator(requester, "requester", new BroadcastChannel(channel));
  const second = createDraftCoordinator(owner, "owner", ownerChannel);
  owner.save(selection);
  try {
    const capture = await first.capture("owner", selection);
    const prepared = await first.prepare(capture, new AbortController().signal);
    vi.useFakeTimers();
    const commit = prepared.commit();
    const failure = expect(commit).rejects.toThrow(/outcome is unconfirmed/i);
    await lost;
    expect(owner.load(selection.sessionFile)).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    await failure;
  } finally {
    vi.useRealTimers();
    first.close();
    second.close();
  }
});

it("cancels a pending preparation and leaves the owner's editor and draft intact", async () => {
  const fixture = setup();
  let settle!: (value: { text: string; attachments: string[] }) => void;
  const pending = new Promise<{ text: string; attachments: string[] }>((resolve) => {
    settle = resolve;
  });
  const release = vi.fn();
  const pause = vi.fn(() => release);
  const discard = vi.fn();
  const unregister = registerDeletionDraft(selection.sessionFile, {
    pause,
    settle: () => pending,
    discardSaved: discard,
  });
  try {
    const capture = await fixture.first.capture("owner", selection);
    const abort = new AbortController();
    const preparing = fixture.first.prepare(capture, abort.signal);
    await vi.waitFor(() => expect(pause).toHaveBeenCalledOnce());
    abort.abort();
    await expect(preparing).rejects.toThrow(/canceled/i);
    settle({ text: selection.draft, attachments: [] });
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(discard).not.toHaveBeenCalled();
    expect(fixture.owner.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    unregister();
    fixture.close();
  }
});

it("releases a prepared editor and refuses a late commit after the pause expires", async () => {
  vi.useFakeTimers();
  const fixture = setup();
  const release = vi.fn();
  const discard = vi.fn();
  const unregister = registerDeletionDraft(selection.sessionFile, {
    pause: () => release,
    settle: async () => ({ text: selection.draft, attachments: [] }),
    discardSaved: discard,
  });
  try {
    const capture = await fixture.first.capture("owner", selection);
    const prepared = await fixture.first.prepare(capture, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(release).toHaveBeenCalledOnce();
    await expect(prepared.commit()).rejects.toThrow(/no longer prepared/i);
    expect(discard).not.toHaveBeenCalled();
    expect(fixture.owner.load(selection.sessionFile)?.draft).toBe(selection.draft);
  } finally {
    unregister();
    fixture.close();
    vi.useRealTimers();
  }
});

it("preserves the saved draft and releases the editor when storage removal fails", async () => {
  const fixture = setup();
  const release = vi.fn();
  const discard = vi.fn();
  const unregister = registerDeletionDraft(selection.sessionFile, {
    pause: () => release,
    settle: async () => ({ text: selection.draft, attachments: [] }),
    discardSaved: discard,
  });
  try {
    const capture = await fixture.first.capture("owner", selection);
    const prepared = await fixture.first.prepare(capture, new AbortController().signal);
    vi.spyOn(fixture.owner, "removeCaptured").mockImplementation(() => {
      throw new Error("Storage blocked");
    });
    await expect(prepared.commit()).rejects.toThrow("Storage blocked");
    expect(fixture.owner.load(selection.sessionFile)?.draft).toBe(selection.draft);
    expect(discard).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  } finally {
    unregister();
    fixture.close();
  }
});
