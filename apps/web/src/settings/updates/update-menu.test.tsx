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
    (item) => item.textContent === text && !item.closest("[hidden]"),
  );
  if (!element) throw new Error(`Missing action: ${text}`);
  await act(async () => element.click());
}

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
          <UpdateMenu desktopAvailable={false} available backendVersion="1.2.3" />
        </Toolbar.Root>,
      ),
    );
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await click("Updates (update available)");
    expect(document.body.textContent).not.toContain("Desktop updates");
    await click("Connected backend updates");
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
      expect(document.querySelector('[role="dialog"]:not([hidden])')?.textContent).toContain(
        "Desktop version 1.2.3",
      ),
    );
    expect(document.querySelector('[role="dialog"]:not([hidden])')?.textContent).not.toContain(
      "Settings",
    );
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
      <UpdateMenu desktopAvailable={false} available={available} />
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
    await click("Connected backend updates");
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
