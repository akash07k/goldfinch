// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { setRemoteMode } from "../../platform/http";
import { beginDeletionDecision, recycleSession } from "../../platform/platform";
import { SessionDelete } from "./session-delete";

vi.mock("../../platform/platform", () => ({
  beginDeletionDecision: vi.fn(),
  endDeletionDecision: vi.fn(),
  recycleSession: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("identifies remote deletion as unavailable without using the local Recycle Bin", async () => {
  setRemoteMode(true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const close = vi.fn();
  try {
    await act(async () =>
      root.render(
        <SessionDelete
          target={{
            cwd: "/srv/project",
            sessionFile: "/srv/session.jsonl",
            sessionId: "one",
            label: "One",
          }}
          canManage
          onClose={close}
          onDeleted={vi.fn()}
        />,
      ),
    );
    expect(document.body.textContent).toContain("Remote session deletion unavailable");
    expect(document.body.textContent).toContain(
      "This client does not offer deletion on a remote backend.",
    );
    expect(document.body.textContent).toContain("Backend session file: /srv/session.jsonl");
    expect(document.body.textContent).not.toContain("Move to Recycle Bin");
    expect(beginDeletionDecision).not.toHaveBeenCalled();
    expect(recycleSession).not.toHaveBeenCalled();
    const button = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Close",
    )!;
    await vi.waitFor(() => expect(document.activeElement).toBe(button));
    await act(async () => button.click());
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.clearAllMocks();
  }
});
