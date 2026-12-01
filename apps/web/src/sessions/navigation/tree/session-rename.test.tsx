// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import { toastForeground } from "../../../feedback/foreground-toast";
import { SessionTree } from "./session-tree";

vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("renames a session from the tree and keeps failures available for retry", async () => {
  const session = {
    id: "one",
    path: "C:\\sessions\\one.jsonl",
    cwd: "C:\\project",
    name: "Original",
    firstMessage: "hello",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
  };
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd: session.cwd,
        sessions: [session],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false }), { status: 200 }))
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Restart before reopening it." } }), {
        status: 422,
      }),
    )
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  const open = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={open} />),
    );
    const item = document.getElementById(`session-${encodeURIComponent(session.path)}`);
    if (!item) throw new Error("Missing session");
    await act(async () => {
      item.focus();
      item.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }),
      );
    });
    const input = document.querySelector<HTMLInputElement>("#session-name");
    if (!input) throw new Error("Missing session rename dialog");
    expect(input.value).toBe("Original");
    expect(document.activeElement).toBe(input);
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!descriptor?.set) throw new Error("Missing input setter");
    await act(async () => {
      descriptor.set?.call(input, "Revised");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      input.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(
      "Invalid conversation action result",
    );
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(toastForeground).toHaveBeenLastCalledWith("Invalid conversation action result", "error");
    await act(async () =>
      input.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(document.querySelector("[role=dialog]")?.textContent).toContain(
      "Restart before reopening it.",
    );
    expect(toastForeground).toHaveBeenLastCalledWith("Restart before reopening it.", "error");
    expect(input.value).toBe("Revised");
    await act(async () =>
      input.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/conversation/rename",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ cwd: session.cwd, sessionFile: session.path, name: "Revised" }),
      }),
    );
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(item);
    expect(toastForeground).toHaveBeenCalledWith("Session renamed.", "success");
    expect(open).not.toHaveBeenCalled();
    await act(async () => {
      item.dispatchEvent(
        new KeyboardEvent("keydown", { key: "u", ctrlKey: true, shiftKey: true, bubbles: true }),
      );
    });
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});
