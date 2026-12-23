// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import { SessionTree } from "./session-tree";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cwd = "C:\\project";
const sessions = Array.from({ length: 101 }, (_, index) => ({
  id: String(index),
  path: `C:\\sessions\\${index}.jsonl`,
  cwd,
  name: `Session ${index}`,
  firstMessage: "",
  modified: "2026-01-01T00:00:00.000Z",
  messageCount: 1,
}));
const discovery: SessionDiscovery = {
  type: "session-discovery",
  directories: [
    { cwd, sessions, today: [], yesterday: [], last7Days: [], last15Days: [], last30Days: [] },
  ],
  errors: [],
};

it("shows long groups a page at a time and focuses the first newly shown session", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionTree discovery={discovery} canOpen canManage onOpen={vi.fn()} />),
    );
    const last = `session-${encodeURIComponent(sessions[100]!.path)}`;
    expect(document.getElementById(last)).toBeNull();
    const more = document.getElementById(`more-all-${encodeURIComponent(cwd)}`)!;
    expect(more.textContent).toContain("Show more (1 not shown)");
    await act(async () => {
      more.focus();
      more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(document.activeElement?.id).toBe(last);
    expect(document.getElementById(more.id)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
