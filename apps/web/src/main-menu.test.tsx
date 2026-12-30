// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { MainMenu } from "./main-menu";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("offers the new chat action in the session menu", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const newChat = vi.fn();
  const noop = () => {};
  try {
    await act(async () =>
      root.render(
        <MainMenu
          canNavigate
          canSearch
          showPaths={false}
          setShowPaths={noop}
          desktop={false}
          updates={{
            desktopAvailable: false,
            backendAvailable: false,
            disabled: true,
            updateAvailable: false,
            openDesktop: noop,
            openBackend: noop,
          }}
          onNewSession={noop}
          onNewChat={newChat}
          onSearch={noop}
          onQuit={noop}
          onProviders={noop}
          onSettings={noop}
          onConnections={noop}
          onShortcuts={noop}
        />,
      ),
    );
    const session = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Session",
    )!;
    await act(async () => session.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (entry) => entry.textContent?.startsWith("New chat"),
    )!;
    await act(async () => item.click());
    await vi.waitFor(() => expect(newChat).toHaveBeenCalledOnce());
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("opens actions after their menu closes and returns focus to the invoking menu", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const settings = vi.fn();
  const noop = () => {};
  try {
    await act(async () =>
      root.render(
        <MainMenu
          canNavigate
          canSearch
          showPaths={false}
          setShowPaths={noop}
          desktop={false}
          updates={{
            desktopAvailable: false,
            backendAvailable: true,
            disabled: false,
            updateAvailable: false,
            openDesktop: noop,
            openBackend: noop,
          }}
          onNewSession={noop}
          onNewChat={noop}
          onSearch={noop}
          onQuit={noop}
          onProviders={noop}
          onSettings={settings}
          onConnections={noop}
          onShortcuts={noop}
        />,
      ),
    );
    const tools = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Tools",
    )!;
    await act(async () => tools.click());
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu).not.toBeNull();
    await act(async () =>
      menu.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await vi.waitFor(() => expect(settings).toHaveBeenCalledOnce());
    expect(document.activeElement).toBe(tools);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("offers an accessible paths checkbox without exposing desktop-only Exit in a browser", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const setShowPaths = vi.fn();
  const noop = () => {};
  try {
    await act(async () =>
      root.render(
        <MainMenu
          canNavigate
          canSearch
          showPaths={false}
          setShowPaths={setShowPaths}
          desktop={false}
          updates={{
            desktopAvailable: false,
            backendAvailable: true,
            disabled: false,
            updateAvailable: false,
            openDesktop: noop,
            openBackend: noop,
          }}
          onNewSession={noop}
          onNewChat={noop}
          onSearch={noop}
          onQuit={noop}
          onProviders={noop}
          onSettings={noop}
          onConnections={noop}
          onShortcuts={noop}
        />,
      ),
    );
    const session = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Session",
    )!;
    await act(async () => session.click());
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    expect(menu.textContent).not.toContain("Exit Goldfinch");
    const checkbox = menu.querySelector('[role="menuitemcheckbox"]')!;
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    await act(async () =>
      checkbox.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "p",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(setShowPaths).toHaveBeenCalledWith(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("routes submenu accelerators to the update action rather than the parent menu", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const backend = vi.fn();
  const connections = vi.fn();
  const noop = () => {};
  try {
    await act(async () =>
      root.render(
        <MainMenu
          canNavigate
          canSearch
          showPaths={false}
          setShowPaths={noop}
          desktop
          updates={{
            desktopAvailable: true,
            backendAvailable: true,
            disabled: false,
            updateAvailable: false,
            openDesktop: noop,
            openBackend: backend,
          }}
          onNewSession={noop}
          onNewChat={noop}
          onSearch={noop}
          onQuit={noop}
          onProviders={noop}
          onSettings={noop}
          onConnections={connections}
          onShortcuts={noop}
        />,
      ),
    );
    const tools = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Tools",
    )!;
    await act(async () => tools.click());
    const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
    await act(async () =>
      menu.dispatchEvent(
        new KeyboardEvent("keydown", { key: "u", bubbles: true, cancelable: true }),
      ),
    );
    const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
      item.textContent?.startsWith("Connected backend updates"),
    )!;
    expect(action).toBeDefined();
    await act(async () =>
      action.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }),
      ),
    );
    await vi.waitFor(() => expect(backend).toHaveBeenCalledOnce());
    expect(connections).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
