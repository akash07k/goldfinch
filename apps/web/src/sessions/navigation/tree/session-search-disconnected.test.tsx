// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
import { SessionTree } from "./session-tree";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("returns focus to an enabled search toggle for open sessions without discovery", async () => {
  const container = document.createElement("div");
  const origin = document.createElement("button");
  origin.id = "new-session";
  document.body.append(container, origin);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={undefined}
          background={[
            {
              sessionId: "one",
              sessionFile: "C:\\sessions\\one.jsonl",
              cwd: "C:\\project",
              status: "ready",
              idle: true,
              waiting: false,
              inputs: [],
              diagnostics: [],
            },
          ]}
          canOpen={false}
          canManage={false}
          onOpen={vi.fn()}
        />,
      ),
    );
    const toggle = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Search",
    )!;
    const search = container.querySelector<HTMLInputElement>("#search-sessions")!;
    origin.focus();
    await act(async () =>
      origin.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(search);
    await act(async () =>
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(unavailable(toggle)).toBe(false);
    expect(document.activeElement).toBe(toggle);
    await act(async () => toggle.click());
    expect(container.querySelector<HTMLElement>('[role="search"]')?.hidden).toBe(false);
    await act(async () => search.focus());
    await act(async () =>
      root.render(
        <SessionTree discovery={undefined} canOpen={false} canManage={false} onOpen={vi.fn()} />,
      ),
    );
    expect(unavailable(toggle)).toBe(true);
    expect(document.activeElement).toBe(origin);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    origin.remove();
  }
});

it("focuses connection recovery when search disappears and new session is disabled", async () => {
  const container = document.createElement("div");
  const create = document.createElement("button");
  create.id = "new-session";
  create.setAttribute("aria-disabled", "true");
  const recovery = document.createElement("p");
  recovery.id = "session-connection-recovery";
  recovery.tabIndex = -1;
  const conversation = document.createElement("section");
  conversation.setAttribute("aria-labelledby", "conversation-title");
  conversation.tabIndex = -1;
  document.body.append(container, create, recovery, conversation);
  const root = createRoot(container);
  const background = [
    {
      sessionId: "one",
      sessionFile: "C:\\sessions\\one.jsonl",
      cwd: "C:\\project",
      status: "ready" as const,
      idle: true,
      waiting: false,
      inputs: [],
      diagnostics: [],
    },
  ];
  try {
    await act(async () =>
      root.render(
        <SessionTree
          discovery={undefined}
          background={background}
          canOpen={false}
          canManage={false}
          onOpen={vi.fn()}
        />,
      ),
    );
    const toggle = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Search",
    );
    if (!toggle) throw new Error("Missing search toggle");
    await act(async () => toggle.click());
    const search = container.querySelector<HTMLInputElement>("#search-sessions");
    if (!search) throw new Error("Missing search input");
    await act(async () => search.focus());
    await act(async () =>
      root.render(
        <SessionTree discovery={undefined} canOpen={false} canManage={false} onOpen={vi.fn()} />,
      ),
    );
    expect(document.activeElement).toBe(recovery);
    await act(async () =>
      root.render(
        <SessionTree
          discovery={undefined}
          background={background}
          canOpen={false}
          canManage={false}
          onOpen={vi.fn()}
        />,
      ),
    );
    await act(async () => search.focus());
    recovery.remove();
    await act(async () =>
      root.render(
        <SessionTree discovery={undefined} canOpen={false} canManage={false} onOpen={vi.fn()} />,
      ),
    );
    expect(document.activeElement).toBe(conversation);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    create.remove();
    recovery.remove();
    conversation.remove();
  }
});
