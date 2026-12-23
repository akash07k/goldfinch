// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import type { ConversationState, SessionDiscovery } from "contracts";
import { SessionTree } from "./tree/session-tree";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("offers undiscovered background sessions without duplicating saved sessions", async () => {
  const cwd = "C:\\project";
  const saved = "C:\\sessions\\saved.jsonl";
  const fresh = "C:\\sessions\\fresh.jsonl";
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions: [
          {
            id: "saved",
            path: saved,
            cwd,
            modified: "2026-01-01",
            messageCount: 1,
            firstMessage: "Saved",
          },
        ],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  const background: NonNullable<ConversationState["background"]> = [
    {
      sessionId: "saved",
      cwd,
      sessionFile: saved.toLowerCase(),
      status: "ready",
      idle: true,
      waiting: false,
      inputs: [],
      diagnostics: [],
    },
    {
      sessionId: "fresh",
      name: "Fresh",
      cwd,
      sessionFile: fresh,
      status: "ready",
      idle: true,
      waiting: false,
      inputs: [],
      diagnostics: [],
    },
    {
      sessionId: "starting",
      cwd,
      sessionFile: "C:\\sessions\\starting.jsonl",
      status: "starting",
      idle: false,
      waiting: false,
      inputs: [],
      diagnostics: [],
    },
  ];
  const open = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={discovery}
          background={background}
          canOpen
          canManage
          onOpen={open}
        />,
      ),
    );
    const region = container.querySelector<HTMLElement>('[aria-label="Other sessions"]')!;
    const buttons = [...region.querySelectorAll("button")];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.textContent).toBe("Fresh");
    const showPaths = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Show session paths",
    )!;
    await act(async () => showPaths.click());
    expect(buttons[0]?.textContent).toContain(fresh);
    await act(async () => showPaths.click());
    expect(unavailable(buttons[1])).toBe(true);
    expect(buttons[1]?.textContent).toContain("starting");
    await act(async () => buttons[0]?.click());
    expect(open).toHaveBeenCalledWith(cwd, fresh);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("can reveal paths for open sessions even before discovery loads", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={undefined}
          background={[
            {
              sessionId: "fresh",
              name: "Fresh",
              cwd: "C:\\project",
              sessionFile: "C:\\sessions\\fresh.jsonl",
              status: "ready",
              idle: true,
              waiting: false,
              inputs: [],
              diagnostics: [],
            },
          ]}
          canOpen
          canManage
          onOpen={vi.fn()}
        />,
      ),
    );
    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Show session paths",
    )!;
    expect(unavailable(toggle)).toBe(false);
    await act(async () => toggle.click());
    expect(container.querySelector('[aria-label="Other sessions"]')?.textContent).toContain(
      "C:\\sessions\\fresh.jsonl",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps a discovered destination unavailable while its startup is pending", async () => {
  const cwd = "C:\\project";
  const path = "C:\\sessions\\destination.jsonl";
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [
      {
        cwd,
        sessions: [
          {
            id: "destination",
            path,
            cwd,
            modified: "2026-01-01",
            messageCount: 1,
            firstMessage: "Fork",
          },
        ],
        today: [],
        yesterday: [],
        last7Days: [],
        last15Days: [],
        last30Days: [],
      },
    ],
    errors: [],
  };
  const background: NonNullable<ConversationState["background"]> = [
    {
      sessionId: "destination",
      cwd,
      sessionFile: path,
      status: "starting",
      idle: false,
      waiting: false,
      inputs: [],
      diagnostics: [],
    },
  ];
  const open = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={discovery}
          background={background}
          canOpen
          canManage
          onOpen={open}
        />,
      ),
    );
    const item = container.querySelector<HTMLElement>("[data-session-file]")!;
    expect(item.getAttribute("aria-disabled")).toBe("true");
    await act(async () => item.click());
    expect(open).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
