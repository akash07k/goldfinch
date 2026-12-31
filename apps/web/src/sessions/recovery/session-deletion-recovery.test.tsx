// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { recycleSession } from "../../platform/platform";
import { SessionDelete } from "./session-delete";
import { SessionTree } from "../navigation/tree/session-tree";
import {
  deletePreparedSession,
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
  discardUnsavedSession: vi.fn(),
  dismissSessionDeletion: vi.fn(),
  prepareSessionDeletion: vi.fn(),
  retrySessionDeletionCleanup: vi.fn(),
  sessionDeletionStatus: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => sessionStorage.removeItem("goldfinch.session-deletion-cleanup"));

it("keeps an uncertain recycle outcome until the user acknowledges it", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion)
    .mockReset()
    .mockResolvedValue({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus).mockReset().mockResolvedValue({ status: "ready" });
  vi.mocked(recycleSession).mockReset().mockRejectedValue(new Error("Response lost"));
  vi.mocked(dismissSessionDeletion).mockReset().mockResolvedValue({ ok: true });
  const deleted = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (open: boolean) =>
    root.render(
      <SessionDelete
        target={open ? target : null}
        canManage
        onClose={() => render(false)}
        onDeleted={deleted}
      />,
    );
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => render(true));
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("uncertain");
    expect(deleted).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).not.toBeNull();
    await act(async () => button("Close").click());
    await act(async () => button("Review session deletion cleanup").click());
    await act(async () => button("Check cleanup").click());
    await act(async () => button("Dismiss deletion").click());
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).not.toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("still uncertain");
    await act(async () => button("Forget recovery").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("does not confirm");
    await act(async () => button("Confirm forget").click());
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.mocked(sessionDeletionStatus).mockReset();
    vi.mocked(recycleSession).mockReset();
    vi.mocked(dismissSessionDeletion).mockReset();
    vi.clearAllMocks();
  }
});

it("keeps an uncertain outcome when the deletion reservation no longer exists", async () => {
  sessionStorage.setItem(
    "goldfinch.session-deletion-cleanup",
    JSON.stringify({
      endpoint: new URL("/api/conversation/deletion", location.href).href,
      token: "prepared",
      executionStarted: true,
      target: {
        cwd: "C:\\project",
        sessionFile: "C:\\session.jsonl",
        sessionId: "one",
        label: "One",
      },
      unsaved: false,
    }),
  );
  vi.mocked(sessionDeletionStatus).mockRejectedValueOnce(new Error("Invalid session deletion."));
  const deleted = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(<SessionDelete target={null} canManage onClose={vi.fn()} onDeleted={deleted} />),
    );
    await act(async () => button("Review session deletion cleanup").click());
    await act(async () => button("Check cleanup").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Cannot confirm session deletion cleanup",
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "The deletion outcome remains uncertain. Check the session before forgetting this recovery.",
    );
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).not.toBeNull();
    expect(deleted).not.toHaveBeenCalled();
    await act(async () => button("Forget recovery").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("does not confirm");
    await act(async () => button("Confirm forget").click());
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).toBeNull();
    expect(deletePreparedSession).not.toHaveBeenCalled();
    expect(dismissSessionDeletion).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("preserves recovery when dismissal during shutdown cannot be confirmed", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValueOnce({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus).mockResolvedValueOnce({ status: "pending" });
  vi.mocked(dismissSessionDeletion).mockRejectedValueOnce(new Error("Response lost"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (open: boolean) =>
    root.render(
      <SessionDelete
        target={open ? target : null}
        canManage
        onClose={() => render(false)}
        onDeleted={vi.fn()}
      />,
    );
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => render(true));
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await act(async () => button("Dismiss").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Cannot confirm dismissal",
    );
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).not.toBeNull();
    await act(async () => button("Cancel").click());
    expect(button("Review session deletion cleanup")).toBeTruthy();
    vi.mocked(sessionDeletionStatus).mockResolvedValueOnce({ status: "pending" });
    vi.mocked(dismissSessionDeletion).mockResolvedValueOnce({ ok: true });
    await act(async () => button("Review session deletion cleanup").click());
    await act(async () => button("Check cleanup").click());
    await act(async () => button("Dismiss deletion").click());
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("recovers failed cleanup after the dialog closes and the frontend reloads", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValue({ token: "prepared", unsaved: false });
  vi.mocked(sessionDeletionStatus)
    .mockResolvedValueOnce({ status: "ready" })
    .mockResolvedValueOnce({ status: "cleanup-failed", message: "Cannot save drafts" })
    .mockResolvedValueOnce({ status: "cleanup-failed", message: "Cannot save drafts" });
  vi.mocked(recycleSession).mockRejectedValueOnce(new Error("Cleanup failed"));
  vi.mocked(retrySessionDeletionCleanup).mockResolvedValueOnce({ ok: true });
  const deleted = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const fallback = document.body.appendChild(document.createElement("button"));
  fallback.textContent = "New session";
  let root = createRoot(container);
  const render = (open: boolean) =>
    root.render(
      <SessionDelete
        target={open ? target : null}
        canManage
        onClose={() => render(false)}
        onDeleted={deleted}
        finalFocus={() => fallback}
      />,
    );
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => render(true));
    const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
    if (!form) throw new Error("Missing deletion form");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await act(async () => button("Close").click());
    expect(button("Review session deletion cleanup")).toBeTruthy();

    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => render(false));
    await act(async () => {
      button("Review session deletion cleanup").focus();
      button("Review session deletion cleanup").click();
    });
    await act(async () => button("Check cleanup").click());
    vi.mocked(retrySessionDeletionCleanup).mockReset().mockRejectedValueOnce(new Error("Offline"));
    await act(async () => {
      button("Retry cleanup").focus();
      button("Retry cleanup").click();
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(button("Check cleanup")));
    vi.mocked(sessionDeletionStatus).mockResolvedValueOnce({
      status: "cleanup-failed",
      message: "Cannot save drafts",
    });
    vi.mocked(retrySessionDeletionCleanup).mockResolvedValueOnce({ ok: true });
    await act(async () => button("Check cleanup").click());
    await act(async () => button("Retry cleanup").click());

    expect(recycleSession).toHaveBeenCalledTimes(1);
    expect(retrySessionDeletionCleanup).toHaveBeenCalledWith("prepared");
    expect(deleted).toHaveBeenCalledWith(target, false);
    expect(document.body.textContent).not.toContain("Review session deletion cleanup");
    await vi.waitFor(() => expect(document.activeElement).toBe(fallback));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    fallback.remove();
    sessionStorage.removeItem("goldfinch.session-deletion-cleanup");
    vi.clearAllMocks();
  }
});

it("does not delete if its recovery record cannot be saved", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  vi.mocked(prepareSessionDeletion).mockResolvedValueOnce({ token: "prepared", unsaved: false });
  vi.mocked(dismissSessionDeletion).mockResolvedValueOnce({ ok: true });
  const storage = sessionStorage;
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.getItem(key),
    removeItem: (key: string) => storage.removeItem(key),
    setItem: () => {
      throw new Error("Storage unavailable");
    },
  });
  const container = document.body.appendChild(document.createElement("div"));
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
    expect(recycleSession).not.toHaveBeenCalled();
    expect(deletePreparedSession).not.toHaveBeenCalled();
    expect(dismissSessionDeletion).toHaveBeenCalledWith("prepared");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Storage unavailable");
  } finally {
    vi.unstubAllGlobals();
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("reports stale and disconnected recovery without retrying deletion or cleanup", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  sessionStorage.setItem(
    "goldfinch.session-deletion-cleanup",
    JSON.stringify({
      endpoint: new URL("/api/conversation/deletion", location.href).href,
      token: "stale",
      target,
      unsaved: false,
    }),
  );
  vi.mocked(sessionDeletionStatus).mockRejectedValueOnce(new Error("Invalid session deletion."));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (canManage: boolean) =>
    root.render(
      <SessionDelete target={null} canManage={canManage} onClose={vi.fn()} onDeleted={vi.fn()} />,
    );
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => render(false));
    await act(async () => button("Review session deletion cleanup").click());
    expect(unavailable(button("Check cleanup"))).toBe(true);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Reconnect");
    await act(async () => render(true));
    await act(async () => button("Check cleanup").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Invalid session deletion",
    );
    expect(retrySessionDeletionCleanup).not.toHaveBeenCalled();
    expect(recycleSession).not.toHaveBeenCalled();
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).not.toBeNull();
    await act(async () => button("Forget recovery").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("does not confirm");
    expect(document.activeElement).toBe(button("Confirm forget"));
    const warning = button("Confirm forget").getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(warning)?.textContent).toContain("does not confirm");
    await act(async () => button("Confirm forget").click());
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("keeps recovery visible when the session tree is disconnected and empty", async () => {
  sessionStorage.setItem(
    "goldfinch.session-deletion-cleanup",
    JSON.stringify({
      endpoint: new URL("/api/conversation/deletion", location.href).href,
      token: "prepared",
      target: {
        cwd: "C:\\project",
        sessionFile: "C:\\session.jsonl",
        sessionId: "one",
        label: "One",
      },
      unsaved: false,
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree discovery={undefined} canOpen={false} canManage={false} onOpen={vi.fn()} />,
      ),
    );
    const action = [...container.querySelectorAll("button")].find(
      (element) => element.textContent === "Review session deletion cleanup",
    );
    expect(action).toBeDefined();
    expect(action?.closest("[hidden]")).toBeNull();
    await act(async () => action?.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Reconnect");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("does not check a recovery record against a different backend", async () => {
  sessionStorage.setItem(
    "goldfinch.session-deletion-cleanup",
    JSON.stringify({
      endpoint: "http://127.0.0.1:1234/api/conversation/deletion",
      token: "prepared",
      target: {
        cwd: "C:\\project",
        sessionFile: "C:\\session.jsonl",
        sessionId: "one",
        label: "One",
      },
      unsaved: false,
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(<SessionDelete target={null} canManage onClose={vi.fn()} onDeleted={vi.fn()} />),
    );
    await act(async () => button("Review session deletion cleanup").click());
    await act(async () => button("Check cleanup").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("another backend");
    expect(sessionDeletionStatus).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("rechecks cleanup after a failed recovery retry", async () => {
  const target = {
    cwd: "C:\\project",
    sessionFile: "C:\\session.jsonl",
    sessionId: "one",
    label: "One",
  };
  sessionStorage.setItem(
    "goldfinch.session-deletion-cleanup",
    JSON.stringify({
      endpoint: new URL("/api/conversation/deletion", location.href).href,
      token: "prepared",
      target,
      unsaved: false,
    }),
  );
  vi.mocked(sessionDeletionStatus)
    .mockResolvedValueOnce({ status: "cleanup-failed", message: "Disk unavailable" })
    .mockResolvedValueOnce({ status: "cleanup-failed", message: "Disk unavailable" })
    .mockResolvedValueOnce({ status: "cleanup-failed", message: "Disk unavailable" });
  vi.mocked(retrySessionDeletionCleanup)
    .mockRejectedValueOnce(new Error("Still unavailable"))
    .mockResolvedValueOnce({ ok: true });
  const deleted = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(<SessionDelete target={null} canManage onClose={vi.fn()} onDeleted={deleted} />),
    );
    await act(async () => button("Review session deletion cleanup").click());
    await act(async () => button("Check cleanup").click());
    await act(async () => button("Close").click());
    await act(async () => button("Review session deletion cleanup").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("Retry cleanup");
    await act(async () => button("Check cleanup").click());
    await act(async () => button("Retry cleanup").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Still unavailable");
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).not.toBeNull();
    expect(deleted).not.toHaveBeenCalled();
    await act(async () => button("Check cleanup").click());
    await act(async () => button("Retry cleanup").click());
    expect(deleted).toHaveBeenCalledWith(target, false);
    expect(recycleSession).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("can dismiss a saved reservation when deletion has not started", async () => {
  sessionStorage.setItem(
    "goldfinch.session-deletion-cleanup",
    JSON.stringify({
      endpoint: new URL("/api/conversation/deletion", location.href).href,
      token: "prepared",
      executionStarted: false,
      target: {
        cwd: "C:\\project",
        sessionFile: "C:\\session.jsonl",
        sessionId: "one",
        label: "One",
      },
      unsaved: false,
    }),
  );
  vi.mocked(sessionDeletionStatus)
    .mockRejectedValueOnce(new Error("Connection lost"))
    .mockResolvedValueOnce({ status: "ready" });
  vi.mocked(dismissSessionDeletion).mockResolvedValueOnce({ ok: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (element) => element.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(<SessionDelete target={null} canManage onClose={vi.fn()} onDeleted={vi.fn()} />),
    );
    await act(async () => button("Review session deletion cleanup").click());
    await act(async () => button("Check cleanup").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
      "deletion outcome remains uncertain",
    );
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).not.toBeNull();
    await act(async () => button("Check cleanup").click());
    await act(async () => button("Dismiss deletion").click());
    expect(dismissSessionDeletion).toHaveBeenCalledWith("prepared");
    expect(sessionStorage.getItem("goldfinch.session-deletion-cleanup")).toBeNull();
    expect(recycleSession).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
