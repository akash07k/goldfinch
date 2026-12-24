// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { McpSessionPanel } from "./mcp-session-panel";

const feedback = vi.hoisted(() => ({ announce: vi.fn(), toast: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({
  announceForeground: feedback.announce,
}));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: feedback.toast }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("reports status and runs actions for the selected session", async () => {
  const requests: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing JSON request");
      requests.push(JSON.parse(options.body));
      return Response.json({
        sessionId: "session",
        notices: [{ level: "info", message: "fixture: connected, 1 tool" }],
        tools: [{ name: "ping", description: "Ping", exposure: "hidden" }],
      });
    }),
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const busy = vi.fn();
  const button = (text: string) => {
    const found = [...element.querySelectorAll("button")].find((item) => item.textContent === text);
    if (!found) throw new Error(`Missing ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(<McpSessionPanel sessionId="session" available onBusyChange={busy} />),
    );
    await act(async () => button("Refresh MCP status").click());
    expect(requests).toEqual([{ action: "status", sessionId: "session" }]);
    expect(element.textContent).toContain("fixture: connected, 1 tool");
    expect(element.textContent).toContain("not a live list of server tools");
    expect(element.textContent).toContain("ping (hidden)");
    expect(busy.mock.calls).toEqual([[true], [false]]);
    const input = element.querySelector<HTMLInputElement>("#mcp-action-server")!;
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "fixture", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Reconnect MCP server").click());
    expect(requests.at(-1)).toEqual({
      action: "reconnect",
      sessionId: "session",
      server: "fixture",
    });
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("reports a cancelled server picker without claiming the action finished", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ sessionId: "session", notices: [], tools: [] })),
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(<McpSessionPanel sessionId="session" available onBusyChange={vi.fn()} />),
    );
    const reconnect = [...element.querySelectorAll("button")].find(
      (item) => item.textContent === "Reconnect MCP server",
    )!;
    await act(async () => reconnect.click());
    expect(element.textContent).toContain("MCP action cancelled. Nothing changed.");
    expect(feedback.announce.mock.calls).toEqual([
      ["MCP action in progress."],
      ["MCP action cancelled."],
    ]);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("does not display a delayed result for a different selected session", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>((done) => (resolve = done))),
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const busy = vi.fn();
  try {
    await act(async () =>
      root.render(<McpSessionPanel sessionId="old" available onBusyChange={busy} />),
    );
    await act(async () => element.querySelector("button")!.click());
    // A natively disabled button would drop keyboard focus while the request runs.
    expect(element.querySelector("button")!.disabled).toBe(false);
    expect(element.querySelector("button")!.getAttribute("aria-disabled")).toBe("true");
    await act(async () =>
      root.render(<McpSessionPanel sessionId="new" available onBusyChange={busy} />),
    );
    await act(async () =>
      resolve(
        Response.json({
          sessionId: "old",
          notices: [{ level: "info", message: "old result" }],
          tools: [],
        }),
      ),
    );
    expect(element.textContent).not.toContain("old result");
    expect(element.textContent).toContain("Check the original session");
    expect(feedback.toast).toHaveBeenCalledWith(
      "The conversation or connection changed. Check the original session's MCP state.",
      "warning",
    );
    expect(feedback.announce).toHaveBeenCalledExactlyOnceWith("MCP action in progress.");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
