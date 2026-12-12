// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Toolbar } from "@base-ui/react/toolbar";
import { expect, it, vi } from "vite-plus/test";
import { UpdateMenu } from "./update-menu";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function click(text: string) {
  const element = [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
    (item) => item.textContent === text,
  );
  if (!element) throw new Error(`Missing action: ${text}`);
  await act(async () => element.click());
}

it("offers the manual backend path to a browser without desktop actions", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json({ target: "standalone", includePrerelease: false })),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const openDesktopUpdates = vi.fn();
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu
            desktopAvailable={false}
            localBackend={false}
            backendVersion="1.2.3"
            openDesktopUpdates={openDesktopUpdates}
          />
        </Toolbar.Root>,
      ),
    );
    await click("Updates");
    expect(document.body.textContent).not.toContain("Desktop updates");
    await click("Connected backend updates");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Connected backend version 1.2.3");
      expect(document.body.textContent).toContain("standalone backend must be updated manually");
      expect(document.body.textContent).toContain("warn all connected users");
    });
    expect(openDesktopUpdates).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("routes desktop updates and identifies its local backend", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const openDesktopUpdates = vi.fn();
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu
            desktopAvailable
            localBackend
            backendVersion="1.2.3"
            openDesktopUpdates={openDesktopUpdates}
          />
        </Toolbar.Root>,
      ),
    );
    await click("Updates");
    await click("Desktop updates");
    await vi.waitFor(() => expect(openDesktopUpdates).toHaveBeenCalledOnce());
    await click("Updates");
    await click("Connected backend updates");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "This backend is part of the desktop application and updates with it.",
      ),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
