// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Toolbar } from "@base-ui/react/toolbar";
import { expect, it, vi } from "vite-plus/test";
import { UpdateMenu } from "./update-menu";

vi.mock("../../platform/platform", () => ({
  checkUpdates: vi.fn(),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  hasDesktop: () => false,
  openProviderUrl: vi.fn(),
}));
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
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu desktopAvailable={false} available backendVersion="1.2.3" />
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
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("routes desktop updates and identifies its local backend", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ target: "desktop" })));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu desktopAvailable available backendVersion="1.2.3" desktopVersion="1.2.3" />
        </Toolbar.Root>,
      ),
    );
    await click("Updates");
    await click("Desktop updates");
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
        "Desktop version 1.2.3",
      ),
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("Settings");
    await click("Close");
    await click("Updates");
    await click("Connected backend updates");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "This backend is part of a desktop application and updates with that desktop.",
      ),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
