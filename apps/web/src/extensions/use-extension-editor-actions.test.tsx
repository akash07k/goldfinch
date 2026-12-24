// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { EditorAction } from "contracts";
import { acknowledgeEditorAction, claimEditorAction } from "./extension-editor-api";
import { toastForeground } from "../feedback/foreground-toast";
import { announceForeground } from "../feedback/foreground-announcement";
import { useExtensionEditorActions } from "./use-extension-editor-actions";
import { createSessionReferences } from "../sessions/session-references";
import { SessionReferencesProvider } from "../sessions/session-references-provider";
import { setRemoteMode } from "../platform/http";

vi.mock("./extension-editor-api", () => ({
  acknowledgeEditorAction: vi.fn(),
  claimEditorAction: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({
  isForeground: () => false,
  announceForeground: vi.fn(),
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let container: HTMLDivElement | undefined;
let references = createSessionReferences();
const apply = vi.fn<(action: EditorAction) => void>();
const flush = vi.fn<() => Promise<void>>();
const retrySave = vi.fn();
const canApply = vi.fn(() => true);

function Example({
  actions,
  paused = false,
  connected = true,
  active = true,
}: {
  actions: EditorAction[];
  paused?: boolean;
  connected?: boolean;
  active?: boolean;
}) {
  const result = useExtensionEditorActions({
    sessionId: "one",
    actions,
    active,
    connected,
    paused,
    canApply,
    apply,
    flush,
    retrySave,
  });
  return (
    <>
      <p>{result.issue}</p>
      <p>{result.notice}</p>
      <button onClick={result.retry}>Retry</button>
      {result.claimNeeded && <button onClick={result.claim}>Claim</button>}
      {result.uncertain && <button onClick={() => void result.dismissUncertain()}>Reviewed</button>}
    </>
  );
}

async function render(actions: EditorAction[], paused = false, connected = true, active = true) {
  if (!container) {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () =>
    root?.render(
      <SessionReferencesProvider references={references}>
        <Example actions={actions} paused={paused} connected={connected} active={active} />
      </SessionReferencesProvider>,
    ),
  );
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  references = createSessionReferences();
  vi.resetAllMocks();
  canApply.mockReturnValue(true);
});

it("claims, applies and saves before acknowledging, without repeating after an acknowledgement failure", async () => {
  const action: EditorAction = { id: "a", method: "paste", text: "new", status: "pending" };
  vi.mocked(claimEditorAction).mockResolvedValue("claimed");
  flush.mockResolvedValue();
  vi.mocked(acknowledgeEditorAction)
    .mockRejectedValueOnce(new Error("Disconnected"))
    .mockResolvedValue();
  await render([action]);
  expect(claimEditorAction).toHaveBeenCalledWith("one", "a", false);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(flush).toHaveBeenCalledTimes(1);
  expect(container?.textContent).toContain("Disconnected");
  const retry = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Retry",
  );
  await act(async () => retry!.click());
  expect(retrySave).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledTimes(1);
  expect(acknowledgeEditorAction).toHaveBeenCalledTimes(2);
});

it("does not reapply a claimed operation after the composer is recreated", async () => {
  vi.mocked(claimEditorAction).mockResolvedValue("uncertain");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  const action: EditorAction = { id: "a", method: "paste", text: "new", status: "claimed" };
  await render([action]);
  expect(container?.textContent).toContain("may already have been applied");
  expect(apply).not.toHaveBeenCalled();
  const reviewed = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Reviewed",
  );
  await act(async () => reviewed!.click());
  expect(acknowledgeEditorAction).toHaveBeenCalledWith({
    sessionId: "one",
    id: "a",
    error: expect.stringContaining("user reviewed"),
  });
});

it("does not apply an update if its composer unmounts while the claim is in flight", async () => {
  let resolve!: (value: "claimed") => void;
  vi.mocked(claimEditorAction).mockReturnValue(new Promise<"claimed">((done) => (resolve = done)));
  const action: EditorAction = { id: "a", method: "paste", text: "new", status: "pending" };
  await render([action]);
  expect(claimEditorAction).toHaveBeenCalledWith("one", "a", false);
  await act(async () => root?.unmount());
  root = undefined;
  await act(async () => resolve("claimed"));
  expect(apply).not.toHaveBeenCalled();
  expect(acknowledgeEditorAction).not.toHaveBeenCalled();
});

it("waits for reconnection and requires review after an uncertain claim", async () => {
  const pending: EditorAction = { id: "a", method: "paste", text: "new", status: "pending" };
  vi.mocked(claimEditorAction)
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValue("uncertain");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  await render([pending], false, false);
  expect(claimEditorAction).not.toHaveBeenCalled();
  await render([pending]);
  expect(container?.textContent).toContain("Connection lost");
  await render([{ ...pending, status: "claimed" }]);
  const retry = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Retry",
  );
  await act(async () => retry!.click());
  expect(container?.textContent).toContain("may already have been applied");
  expect(apply).not.toHaveBeenCalled();
  const reviewed = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Reviewed",
  );
  await act(async () => reviewed!.click());
  expect(acknowledgeEditorAction).toHaveBeenCalledWith({
    sessionId: "one",
    id: "a",
    error: expect.stringContaining("user reviewed"),
  });
});

it("reports an inactive session's claim failure when the window regains focus", async () => {
  const action: EditorAction = { id: "a", method: "paste", text: "new", status: "pending" };
  vi.mocked(claimEditorAction).mockRejectedValue(new Error("Connection lost"));
  vi.mocked(toastForeground).mockReturnValueOnce(false).mockReturnValue(true);
  const session = {
    sessionId: "one",
    name: "Original",
    cwd: "C:\\project",
    status: "ready" as const,
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  references.setConversation({ type: "conversation-state", session });
  await render([action], false, true, false);
  references.setConversation({
    type: "conversation-state",
    session: { ...session, name: "Renamed" },
  });
  const message =
    "Extension editor update failed in session Renamed: Connection lost Reopen the session to retry.";
  expect(toastForeground).toHaveBeenCalledOnce();
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toastForeground).toHaveBeenCalledWith(message, "error");
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toastForeground).toHaveBeenCalledTimes(2);
});

it("says why an update needs review after its backend changes", async () => {
  const action: EditorAction = { id: "a", method: "paste", text: "new", status: "pending" };
  vi.mocked(claimEditorAction).mockResolvedValue("claimed");
  flush.mockResolvedValue();
  vi.mocked(acknowledgeEditorAction).mockRejectedValue(new Error("Disconnected"));
  await render([action]);
  setRemoteMode(false);
  vi.mocked(toastForeground).mockClear();
  await act(async () =>
    [...container!.querySelectorAll("button")]
      .find((item) => item.textContent === "Retry")!
      .click(),
  );
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "An extension editor update may already have been applied in another draft. Review it before resolving.",
    "error",
  );
});

it("waits while paused and reports an unavailable caret without changing the draft", async () => {
  const action: EditorAction = { id: "a", method: "paste", text: "new", status: "pending" };
  vi.mocked(claimEditorAction).mockResolvedValue("claimed");
  vi.mocked(acknowledgeEditorAction).mockResolvedValue();
  apply.mockImplementation(() => {
    throw new Error("No saved caret position.");
  });

  await render([action], true);
  expect(claimEditorAction).not.toHaveBeenCalled();
  await render([action]);
  expect(flush).not.toHaveBeenCalled();
  expect(acknowledgeEditorAction).toHaveBeenCalledWith({
    sessionId: "one",
    id: "a",
    error: "No saved caret position.",
  });
  expect(container?.textContent).toContain("No saved caret position.");
});

it("requires a deliberate claim for an update without an identifiable origin", async () => {
  const action: EditorAction = { id: "a", method: "replace", text: "new", status: "pending" };
  vi.mocked(claimEditorAction).mockResolvedValueOnce("review").mockResolvedValueOnce("claimed");
  let acknowledge!: () => void;
  vi.mocked(acknowledgeEditorAction).mockReturnValue(
    new Promise<void>((done) => (acknowledge = done)),
  );
  flush.mockResolvedValue();
  await render([action]);
  expect(apply).not.toHaveBeenCalled();
  const claim = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Claim",
  );
  expect(claim).toBeDefined();
  vi.mocked(announceForeground).mockClear();
  await act(async () => claim!.click());
  expect(claimEditorAction).toHaveBeenLastCalledWith("one", "a", true);
  expect(apply).toHaveBeenCalledOnce();
  expect(announceForeground).not.toHaveBeenCalled();
  await act(async () => acknowledge());
  expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Extension editor update applied.");
});

it("does not block a later update when another frontend resolves an earlier claim", async () => {
  const first: EditorAction = { id: "a", method: "replace", text: "one", status: "pending" };
  const next: EditorAction = { id: "b", method: "replace", text: "two", status: "pending" };
  vi.mocked(claimEditorAction)
    .mockResolvedValueOnce("other")
    .mockResolvedValueOnce("other")
    .mockResolvedValueOnce("claimed");
  await render([first]);
  const claim = [...container!.querySelectorAll("button")].find(
    (item) => item.textContent === "Claim",
  );
  await act(async () => claim!.click());
  expect(container?.textContent).toContain("Another frontend");
  expect(announceForeground).toHaveBeenCalledWith(
    "Another frontend is handling this editor update.",
  );
  await render([next]);
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith(next);
});

it("announces a manual claim only after an acknowledgement retry succeeds", async () => {
  const action: EditorAction = { id: "a", method: "replace", text: "private", status: "pending" };
  vi.mocked(claimEditorAction).mockResolvedValueOnce("review").mockResolvedValueOnce("claimed");
  vi.mocked(acknowledgeEditorAction)
    .mockRejectedValueOnce(new Error("Disconnected"))
    .mockResolvedValueOnce();
  flush.mockResolvedValue();
  await render([action]);
  vi.mocked(announceForeground).mockClear();
  await act(async () =>
    [...container!.querySelectorAll("button")]
      .find((item) => item.textContent === "Claim")!
      .click(),
  );
  expect(announceForeground).not.toHaveBeenCalled();
  await act(async () =>
    [...container!.querySelectorAll("button")]
      .find((item) => item.textContent === "Retry")!
      .click(),
  );
  expect(apply).toHaveBeenCalledOnce();
  expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Extension editor update applied.");
});
