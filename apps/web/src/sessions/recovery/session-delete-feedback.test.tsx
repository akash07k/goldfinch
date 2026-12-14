// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { DeletionDraftSaveFailure, registerDeletionDraft } from "./deletion-draft";
import { toastForeground } from "../../feedback/foreground-toast";
import { endDeletionDecision, recycleSession } from "../../platform/platform";
import { SessionDelete } from "./session-delete";
import {
  dismissSessionDeletion,
  prepareSessionDeletion,
  retrySessionDeletionCleanup,
  sessionDeletionStatus,
} from "../navigation/session-discovery";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../platform/platform", () => ({
  beginDeletionDecision: vi.fn().mockResolvedValue("decision"),
  endDeletionDecision: vi.fn().mockResolvedValue(undefined),
  recycleSession: vi.fn(),
}));
vi.mock("../navigation/session-discovery", () => ({
  deletePreparedSession: vi.fn(),
  dismissSessionDeletion: vi.fn(),
  prepareSessionDeletion: vi.fn(),
  retrySessionDeletionCleanup: vi.fn(),
  sessionDeletionStatus: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => sessionStorage.removeItem("goldfinch.session-deletion-cleanup"));

it.each([false, true])(
  "reports deletion settlement errors without repeating draft errors: %s",
  async (reported) => {
    const failure = new Error("Save failed");
    const target = {
      cwd: "C:\\project",
      sessionFile: "C:\\session.jsonl",
      sessionId: "one",
      label: "One",
    };
    const unregister = registerDeletionDraft(target.sessionFile, {
      pause: () => () => {},
      settle: () => Promise.reject(reported ? new DeletionDraftSaveFailure(failure) : failure),
    });

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <SessionDelete target={target} canManage onClose={vi.fn()} onDeleted={vi.fn()} />,
        ),
      );

      const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
      if (!form) throw new Error("Missing deletion form");
      await act(async () =>
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
      );
      const dialog = document.querySelector('[role="dialog"]');
      expect(dialog?.textContent).toContain("Save failed");
      expect(dialog?.textContent).toContain("Recoverable draft and attachments are kept.");
      expect(dialog?.querySelector('[role="alert"]')).toBeNull();
      if (reported) expect(toastForeground).not.toHaveBeenCalled();
      else
        expect(toastForeground).toHaveBeenCalledWith(
          "Save failed Recoverable draft and attachments are kept.",
          "error",
        );
    } finally {
      await act(async () => root.unmount());
      unregister();
      container.remove();
      vi.clearAllMocks();
    }
  },
);

it("keeps confirmed cleanup reserved when its dialog is closed", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValue({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus)
    .mockResolvedValueOnce({ status: "ready" })
    .mockResolvedValueOnce({ status: "cleanup-failed", message: "Cannot save drafts" });
  vi.mocked(recycleSession).mockRejectedValueOnce(new Error("Cleanup failed"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const render = (open: boolean) =>
      root.render(
        <SessionDelete
          target={open ? target : null}
          canManage
          onClose={() => render(false)}
          onDeleted={vi.fn()}
        />,
      );
    await act(async () => render(true));
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const close = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (element) => element.textContent === "Close",
    );
    if (!close) throw new Error("Missing Close button");
    await act(async () => close.click());
    expect(dismissSessionDeletion).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("reports confirmed deletion alongside a Windows operation warning", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValue({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus).mockResolvedValueOnce({ status: "ready" });
  vi.mocked(recycleSession).mockResolvedValueOnce({
    outcome: "recycled",
    warning: "Windows operation failed",
  });
  const deleted = vi.fn();
  const close = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionDelete target={target} canManage onClose={close} onDeleted={deleted} />),
    );
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(deleted).toHaveBeenCalledWith(target, false);
    expect(close).toHaveBeenCalled();
    expect(toastForeground).toHaveBeenCalledWith(
      "The session was moved to the Recycle Bin, but Windows operation failed",
      "error",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("preserves the Windows warning if releasing the decision fails", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValue({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus).mockResolvedValueOnce({ status: "ready" });
  vi.mocked(recycleSession).mockResolvedValueOnce({
    outcome: "recycled",
    warning: "Windows operation failed",
  });
  vi.mocked(endDeletionDecision).mockRejectedValueOnce(new Error("Cannot release decision"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionDelete target={target} canManage onClose={vi.fn()} onDeleted={vi.fn()} />,
      ),
    );
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const message = document.querySelector('[role="dialog"]')?.textContent;
    expect(message).toContain("The session was deleted");
    expect(message).toContain("Windows operation failed");
    expect(message).toContain("Cannot release decision");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("keeps a confirmed outcome when backend cleanup cannot be checked", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValue({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus)
    .mockResolvedValueOnce({ status: "ready" })
    .mockRejectedValueOnce(new Error("Backend unavailable"));
  vi.mocked(recycleSession).mockResolvedValueOnce({
    outcome: "recycled",
    cleanupError: "Cannot confirm ownership release",
    warning: "Windows operation failed",
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionDelete target={target} canManage onClose={vi.fn()} onDeleted={vi.fn()} />,
      ),
    );
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const message = document.querySelector('[role="dialog"]')?.textContent;
    expect(message).toContain("The session was deleted, but cleanup could not be confirmed");
    expect(message).toContain("Windows operation failed");
    expect(message).toContain("Backend unavailable");
    expect(message).not.toContain("deletion outcome may be uncertain");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("rechecks a timed-out cleanup and offers retry after a late failure", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValue({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus)
    .mockResolvedValueOnce({ status: "ready" })
    .mockResolvedValueOnce({ status: "cleaning" })
    .mockResolvedValueOnce({ status: "cleanup-failed", message: "Cannot save drafts" });
  vi.mocked(recycleSession).mockResolvedValueOnce({
    outcome: "recycled",
    cleanupError: "Cleanup timed out",
  });
  vi.mocked(retrySessionDeletionCleanup).mockResolvedValueOnce({ ok: true });
  const deleted = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionDelete target={target} canManage onClose={vi.fn()} onDeleted={deleted} />,
      ),
    );
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const button = (text: string) => {
      const found = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
      ].find((element) => element.textContent === text);
      if (!found) throw new Error(`Missing button: ${text}`);
      return found;
    };
    await act(async () => button("Check cleanup").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Cannot save drafts");
    await act(async () => button("Retry cleanup").click());
    expect(recycleSession).toHaveBeenCalledTimes(1);
    expect(deleted).toHaveBeenCalledWith(target, false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("retries confirmed cleanup without deleting the session again", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValue({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus)
    .mockResolvedValueOnce({ status: "ready" })
    .mockResolvedValueOnce({ status: "cleanup-failed", message: "Cannot save drafts" });
  vi.mocked(recycleSession).mockRejectedValueOnce(new Error("Cleanup failed"));
  vi.mocked(retrySessionDeletionCleanup)
    .mockRejectedValueOnce(new Error("The session file exists again"))
    .mockResolvedValueOnce({ ok: true });
  const onDeleted = vi.fn();
  const onClose = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionDelete target={target} canManage onClose={onClose} onDeleted={onDeleted} />,
      ),
    );
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const button = () =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
        (element) => element.textContent === "Retry cleanup",
      );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "The session was deleted",
    );
    expect(onDeleted).not.toHaveBeenCalled();
    expect(button()).toBeDefined();
    await act(async () => button()?.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("exists again");
    expect(onDeleted).not.toHaveBeenCalled();
    await act(async () => button()?.click());
    expect(recycleSession).toHaveBeenCalledTimes(1);
    expect(retrySessionDeletionCleanup).toHaveBeenCalledTimes(2);
    expect(onDeleted).toHaveBeenCalledWith(target, false);
    expect(onClose).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
