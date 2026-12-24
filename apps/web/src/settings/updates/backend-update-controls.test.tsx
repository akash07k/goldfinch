// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { setRemoteMode } from "../../platform/http";
import { toastForeground } from "../../feedback/foreground-toast";
import { BackendUpdateControls } from "./backend-update-controls";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  setRemoteMode(false);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete window.__TAURI__;
});

function requestedChannel(options: RequestInit | undefined) {
  if (typeof options?.body !== "string") throw new Error("Missing update request body");
  const value: unknown = JSON.parse(options.body);
  if (
    typeof value !== "object" ||
    value === null ||
    !("includePrerelease" in value) ||
    typeof value.includePrerelease !== "boolean"
  )
    throw new Error("Invalid update request body");
  return value.includePrerelease;
}

it("checks a connected standalone backend once and emits a local notice", async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input) =>
    typeof input === "string" && input.endsWith("/check")
      ? Response.json({ status: "available", version: "1.1.0", notes: "- Fix" })
      : Response.json({ target: "standalone", includePrerelease: false }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const available = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls autoCheck onAvailable={available} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Backend version 1.1.0"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(available).toHaveBeenLastCalledWith(true);
    expect(toastForeground).toHaveBeenCalledWith(
      "Backend version 1.1.0 is available. Open Updates to review it.",
      "info",
      false,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not check a desktop-owned backend automatically", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({ target: "desktop" }));
  vi.stubGlobal("fetch", fetchMock);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls autoCheck />));
    await vi.waitFor(() => expect(container.textContent).toContain("updates with that desktop"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports an automatic backend check failure without recording shared history", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) =>
      typeof input === "string" && input.endsWith("/check")
        ? Response.json({ error: { message: "GitHub unavailable." } }, { status: 502 })
        : Response.json({ target: "standalone", includePrerelease: false }),
    ),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls autoCheck />));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Cannot check for updates: GitHub unavailable."),
    );
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot check for updates: GitHub unavailable.",
      "error",
      false,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("uses the shared channel, refreshes conflicts, and links an eligible release", async () => {
  let includePrerelease = false;
  const fetchMock = vi.fn<typeof fetch>(async (input, options) => {
    if (typeof input !== "string") throw new Error("Expected an update URL");
    const url = input;
    if (url.endsWith("/channel")) {
      includePrerelease = requestedChannel(options);
      return Response.json({ target: "standalone", includePrerelease });
    }
    if (url.endsWith("/check")) {
      const expected = requestedChannel(options);
      if (expected !== includePrerelease)
        return Response.json(
          { error: { code: "channel-changed", message: "Channel changed." } },
          { status: 409 },
        );
      return Response.json({
        status: "available",
        version: "1.3.0-beta.1",
        notes: "## Backend fixes\n\n- Improved recovery",
      });
    }
    return Response.json({ target: "standalone", includePrerelease });
  });
  vi.stubGlobal("fetch", fetchMock);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls />));
    await vi.waitFor(() =>
      expect(container.textContent).toContain("This choice is shared by connected clients"),
    );
    const select = container.querySelector<HTMLSelectElement>("#backend-update-channel")!;
    expect(select.value).toBe("stable");
    includePrerelease = true;
    const check = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Check for backend updates"),
    )!;
    await act(async () => check.click());
    await vi.waitFor(() => expect(select.value).toBe("prerelease"));
    expect(container.textContent).toContain("Another client changed");
    await act(async () => check.click());
    await vi.waitFor(() => expect(container.textContent).toContain("1.3.0-beta.1 is available"));
    expect(container.textContent).toContain("Improved recovery");
    const release = [...container.querySelectorAll("a")].find((item) =>
      item.textContent?.includes("Open the backend release"),
    );
    expect(release?.href).toBe("https://github.com/akash07k/goldfinch/releases/tag/v1.3.0-beta.1");
    await act(async () => {
      select.value = "stable";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(includePrerelease).toBe(false);
    expect(container.textContent).not.toContain("Improved recovery");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps the channel choice focusable while a check is running", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>((input) =>
      typeof input === "string" && input.endsWith("/check")
        ? new Promise<Response>(() => {})
        : Promise.resolve(Response.json({ target: "standalone", includePrerelease: false })),
    ),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls autoCheck />));
    await vi.waitFor(() => {
      const select = container.querySelector<HTMLSelectElement>("#backend-update-channel")!;
      expect(select.getAttribute("aria-disabled")).toBe("true");
      expect(select.disabled).toBe(false);
    });
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Checking for backend updates...",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("shows errors and prevents actions after the backend connection changes", async () => {
  const fetchMock = vi.fn<typeof fetch>(async (input) =>
    typeof input === "string" && input.endsWith("/check")
      ? Response.json({ error: { message: "GitHub returned HTTP 403." } }, { status: 502 })
      : Response.json({ target: "standalone", includePrerelease: false }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls />));
    await vi.waitFor(() =>
      expect(container.querySelector("#backend-update-channel")).not.toBeNull(),
    );
    const check = container.querySelector<HTMLButtonElement>("button")!;
    await act(async () => check.click());
    expect(container.textContent).toContain("GitHub returned HTTP 403");
    setRemoteMode(true);
    await act(async () => check.click());
    expect(container.textContent).toContain("The backend connection changed");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry loading update options",
    )!;
    retry.focus();
    setRemoteMode(false);
    await act(async () => retry.click());
    await vi.waitFor(() => expect(retry.isConnected).toBe(false));
    expect(document.activeElement).toBe(container.querySelector("#backend-update-channel"));
    expect(check.getAttribute("aria-disabled")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("blocks the old channel while reconnecting and checks again after a retry", async () => {
  let reply: ((response: Response) => void) | undefined;
  let fail = false;
  const fetchMock = vi.fn<typeof fetch>((input) => {
    if (typeof input === "string" && input.endsWith("/check"))
      return Promise.resolve(Response.json({ status: "none" }));
    if (fail) return new Promise<Response>((resolve) => (reply = resolve));
    return Promise.resolve(Response.json({ target: "standalone", includePrerelease: false }));
  });
  vi.stubGlobal("fetch", fetchMock);
  const checks = () =>
    fetchMock.mock.calls.filter(([input]) => typeof input === "string" && input.endsWith("/check"))
      .length;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls autoCheck />));
    await vi.waitFor(() => expect(checks()).toBe(1));
    await act(async () => root.render(<BackendUpdateControls autoCheck available={false} />));
    fail = true;
    await act(async () => root.render(<BackendUpdateControls autoCheck />));
    const select = container.querySelector<HTMLSelectElement>("#backend-update-channel")!;
    expect(select.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      reply!(Response.json({ error: { message: "Offline." } }, { status: 502 }));
    });
    await vi.waitFor(() => expect(container.textContent).toContain("Offline."));
    fail = false;
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry loading update options",
    )!;
    await act(async () => retry.click());
    await vi.waitFor(() => expect(checks()).toBe(2));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("opens a release in the system browser from a desktop client", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  window.__TAURI__ = { core: { invoke } };
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) =>
      typeof input === "string" && input.endsWith("/check")
        ? Response.json({ status: "available", version: "1.1.0", notes: "" })
        : Response.json({ target: "standalone", includePrerelease: false }),
    ),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls />));
    await vi.waitFor(() => expect(container.querySelector("button")).not.toBeNull());
    await act(async () => container.querySelector("button")!.click());
    await vi.waitFor(() => expect(container.querySelectorAll("a")).toHaveLength(2));
    const release = [...container.querySelectorAll("a")].find((item) =>
      item.textContent?.includes("Open the backend release"),
    );
    if (!release) throw new Error("Missing backend release link.");
    await act(async () => release.click());
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|open_provider_url", {
      url: "https://github.com/akash07k/goldfinch/releases/tag/v1.1.0",
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not offer standalone actions for a desktop-owned backend", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ target: "desktop" })));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls />));
    await vi.waitFor(() => expect(container.textContent).toContain("updates with that desktop"));
    expect(container.querySelector("#backend-update-channel")).toBeNull();
    expect(container.textContent).not.toContain("Check for backend updates");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
