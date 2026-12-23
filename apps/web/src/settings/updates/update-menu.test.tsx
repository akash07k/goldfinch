// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { Toolbar } from "@base-ui/react/toolbar";
import { expect, it, vi } from "vite-plus/test";
import { checkUpdates, downloadUpdate, installUpdate } from "../../platform/platform";
import { installQuitDraftBridge } from "../../platform/quit-draft";
import { UpdateMenu } from "./update-menu";

vi.mock("../../platform/platform", () => ({
  checkUpdates: vi.fn().mockResolvedValue({ status: "no-update" }),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  hasDesktop: () => false,
  openProviderUrl: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function click(text: string) {
  const element = [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
    (item) => item.textContent === text && !item.closest("[hidden]"),
  );
  if (!element) throw new Error(`Missing action: ${text}`);
  await act(async () => element.click());
}

it.each([
  { name: "desktop", available: true, action: "Desktop updates (D)" },
  { name: "connected backend", available: true, action: "Connected backend updates (C)" },
  { name: "disconnected backend", available: false, action: "Connected backend updates (C)" },
])("provides one working Close button for $name updates", async ({ available, action }) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ target: "desktop" })));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu desktopAvailable localBackend={false} available={available} />
        </Toolbar.Root>,
      ),
    );
    await click("Updates");
    await click(action);
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]:not([hidden])')).not.toBeNull(),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]:not([hidden])');
    expect(document.activeElement).toBe(dialog?.querySelector('[data-slot="dialog-title"]'));
    const closeButtons = [...(dialog?.querySelectorAll("button") ?? [])].filter(
      (button) => (button.getAttribute("aria-label") ?? button.textContent?.trim()) === "Close",
    );
    expect(closeButtons).toHaveLength(1);
    await act(async () => closeButtons[0]?.click());
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]:not([hidden])')).toBeNull(),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});

it("offers the manual backend path to a browser without desktop actions", async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input) =>
    typeof input === "string" && input.endsWith("/check")
      ? Response.json({ status: "available", version: "1.3.0", notes: "- Fix" })
      : Response.json({ target: "standalone", includePrerelease: false }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu
            desktopAvailable={false}
            localBackend={false}
            available
            backendVersion="1.2.3"
          />
        </Toolbar.Root>,
      ),
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await click("Updates (update available)");
    expect(document.body.textContent).not.toContain("Desktop updates");
    await click("Connected backend updates (update available) (C)");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Connected backend version 1.2.3");
      expect(document.body.textContent).toContain("standalone backend must be updated manually");
      expect(document.body.textContent).toContain("warn all connected users");
    });
    expect(document.body.textContent).toContain("Backend version 1.3.0 is available.");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("keeps the startup desktop result when its dialog opens and closes", async () => {
  vi.mocked(checkUpdates).mockResolvedValueOnce({
    status: "available",
    version: "2.0.0",
    notes: "- Desktop fix",
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ target: "desktop" })));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu desktopAvailable localBackend={false} available desktopVersion="1.0.0" />
        </Toolbar.Root>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Updates (update available)"));
    await click("Updates (update available)");
    await click("Desktop updates (update available) (D)");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Desktop fix"));
    await click("Close");
    await click("Updates (update available)");
    await click("Desktop updates (update available) (D)");
    expect(document.body.textContent).toContain("Desktop fix");
    expect(checkUpdates).toHaveBeenCalledTimes(1);
    expect(downloadUpdate).not.toHaveBeenCalled();
    expect(installUpdate).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});

it("blocks desktop installation while a guarded Quit is in progress", async () => {
  vi.mocked(checkUpdates).mockResolvedValueOnce({
    status: "available",
    version: "2.0.0",
    notes: "",
  });
  vi.mocked(downloadUpdate).mockResolvedValueOnce();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ target: "desktop" })));
  const reply = vi.fn().mockResolvedValue(undefined);
  const dispose = installQuitDraftBridge(reply);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu desktopAvailable localBackend={false} available />
        </Toolbar.Root>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Updates (update available)"));
    await click("Updates (update available)");
    await click("Desktop updates (update available) (D)");
    await click("Download update");
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "update-test" })),
    );
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("update-test", null, []));
    const install = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Install and restart",
    );
    expect(install?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => install?.click());
    expect(installUpdate).not.toHaveBeenCalled();
    await act(async () =>
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "update-test" })),
    );
    expect(install?.getAttribute("aria-disabled")).toBe("false");
  } finally {
    dispose();
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});

it("shows only desktop updates for the local backend without checking it separately", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toolbar.Root>
          <UpdateMenu
            desktopAvailable
            localBackend
            available
            backendVersion="1.2.3"
            desktopVersion="1.2.3"
          />
        </Toolbar.Root>,
      ),
    );
    await click("Updates");
    expect(document.body.textContent).not.toContain("Connected backend updates");
    await act(async () =>
      document
        .querySelector('[role="menu"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true })),
    );
    await vi.waitFor(() =>
      expect(document.querySelector('[role="dialog"]:not([hidden])')?.textContent).toContain(
        "Desktop version 1.2.3",
      ),
    );
    expect(document.querySelector('[role="dialog"]:not([hidden])')?.textContent).not.toContain(
      "Settings",
    );
    expect(document.body.textContent).toContain(
      "The local backend updates with the desktop application.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("disables the local updates menu until desktop actions are available", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (desktopAvailable: boolean) => (
    <Toolbar.Root>
      <UpdateMenu desktopAvailable={desktopAvailable} localBackend available />
    </Toolbar.Root>
  );
  try {
    await act(async () => root.render(render(false)));
    const trigger = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Updates",
    );
    expect(trigger?.getAttribute("aria-disabled")).toBe("true");
    await act(async () => trigger?.click());
    expect(document.querySelector('[role="menu"]')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    await act(async () => root.render(render(true)));
    expect(trigger?.getAttribute("aria-disabled")).not.toBe("true");
    await click("Updates");
    expect(document.body.textContent).toContain("Desktop updates");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});

it("switches backend checks when changing between Local and remote", async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input) =>
    typeof input === "string" && input.endsWith("/check")
      ? Response.json({ status: "available", version: "2.0.0", notes: "" })
      : Response.json({ target: "standalone", includePrerelease: false }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (localBackend: boolean) => (
    <Toolbar.Root>
      <UpdateMenu desktopAvailable localBackend={localBackend} available />
    </Toolbar.Root>
  );
  try {
    await act(async () => root.render(render(true)));
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => root.render(render(false)));
    await vi.waitFor(() => expect(container.textContent).toContain("Updates (update available)"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => root.render(render(true)));
    expect(container.textContent).not.toContain("update available");
    await click("Updates");
    expect(document.body.textContent).not.toContain("Connected backend updates");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});

it("keeps update instructions on screen across a disconnect", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async () =>
      Response.json({ target: "standalone", includePrerelease: false }),
    ),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (available: boolean) => (
    <Toolbar.Root>
      <UpdateMenu desktopAvailable={false} localBackend={false} available={available} />
    </Toolbar.Root>
  );
  try {
    await act(async () => root.render(render(true)));
    await click("Updates");
    await click("Connected backend updates (C)");
    await vi.waitFor(() =>
      expect(document.querySelector("#backend-update-channel")).not.toBeNull(),
    );
    const dialog = document.querySelector('[role="dialog"]');
    const select = document.querySelector<HTMLSelectElement>("#backend-update-channel")!;
    select.focus();
    await act(async () => root.render(render(false)));
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    expect(document.activeElement).toBe(select);
    expect(select.getAttribute("aria-disabled")).toBe("true");
    expect(dialog?.textContent).toContain("Reconnect to check for backend updates.");
    expect(dialog?.textContent).toContain("warn all connected users");
    await act(async () => root.render(render(true)));
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    await vi.waitFor(() => expect(select.hasAttribute("aria-disabled")).toBe(false));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("discards a pending check when the connected backend changes", async () => {
  let resolveCheck: (value: Response) => void = () => {
    throw new Error("Missing pending backend check.");
  };
  let targets = 0;
  const fetchMock = vi.fn<typeof fetch>((input) => {
    if (typeof input === "string" && input.endsWith("/check"))
      return new Promise((resolve) => {
        resolveCheck = resolve;
      });
    targets++;
    return Promise.resolve(
      Response.json(
        targets === 1 ? { target: "standalone", includePrerelease: false } : { target: "desktop" },
      ),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (available: boolean) => (
    <Toolbar.Root>
      <UpdateMenu desktopAvailable={false} localBackend={false} available={available} />
    </Toolbar.Root>
  );
  try {
    await act(async () => root.render(render(true)));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => root.render(render(false)));
    await act(async () => root.render(render(true)));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await act(async () =>
      resolveCheck(Response.json({ status: "available", version: "9.0.0", notes: "" })),
    );
    expect(container.textContent).not.toContain("update available");
    await click("Updates");
    await click("Connected backend updates (C)");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("updates with that desktop"),
    );
    expect(document.body.textContent).not.toContain("9.0.0");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
