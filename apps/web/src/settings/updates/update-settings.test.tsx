// @vitest-environment happy-dom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { toastForeground } from "../../feedback/foreground-toast";
import { checkUpdates, downloadUpdate, installUpdate } from "../../platform/platform";
import { UpdateSettings } from "./update-settings";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../platform/platform", () => ({
  checkUpdates: vi.fn(),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  hasDesktop: () => false,
  openProviderUrl: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.resetAllMocks());

function button(container: HTMLElement, name: string) {
  const found = [...container.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

it("requires explicit check and download before installation and protects unsaved settings", async () => {
  vi.mocked(checkUpdates).mockResolvedValue({ status: "available", version: "0.1.1", notes: "" });
  vi.mocked(downloadUpdate).mockResolvedValue();
  vi.mocked(installUpdate).mockResolvedValue();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<UpdateSettings available unsavedSettings={false} />));
    expect(container.textContent).toContain(
      "Updates come from public GitHub Releases and do not require a GitHub account.",
    );
    const check = button(container, "Check for updates");
    const download = button(container, "Download update");
    const install = button(container, "Install and restart");
    expect(download.getAttribute("aria-disabled")).toBe("true");
    expect(install.getAttribute("aria-disabled")).toBe("true");
    expect(checkUpdates).not.toHaveBeenCalled();
    await act(async () => check.click());
    expect(container.textContent).toContain("Version 0.1.1 is available.");
    expect(container.textContent).toContain("Release notes are unavailable");
    expect(container.textContent).toContain("View complete changelog");
    expect(downloadUpdate).not.toHaveBeenCalled();
    await act(async () => download.click());
    expect(installUpdate).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        <UpdateSettings
          available
          unsavedSettings={false}
          installUnavailableReason="Select Local before installing a desktop update."
        />,
      ),
    );
    expect(install.getAttribute("aria-disabled")).toBe("true");
    expect(container.textContent).toContain("Select Local before installing a desktop update.");
    await act(async () => install.click());
    expect(installUpdate).not.toHaveBeenCalled();
    await act(async () => root.render(<UpdateSettings available unsavedSettings />));
    expect(install.getAttribute("aria-disabled")).toBe("true");
    expect(container.textContent).toContain("Save or discard unsaved settings");
    await act(async () => install.click());
    expect(installUpdate).not.toHaveBeenCalled();
    await act(async () => root.render(<UpdateSettings available unsavedSettings={false} />));
    await act(async () => install.click());
    expect(installUpdate).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Follow the Quit prompts");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("renders the selected desktop release notes safely", async () => {
  vi.mocked(checkUpdates).mockResolvedValue({
    status: "available",
    version: "0.1.1",
    notes: "## Improvements\n\n- Better updates\n\n<script>unsafe()</script>",
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<UpdateSettings available unsavedSettings={false} />));
    await act(async () => button(container, "Check for updates").click());
    expect(container.textContent).toContain("Better updates");
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("a")?.href).toBe(
      "https://github.com/akash07k/goldfinch/blob/main/CHANGELOG.md",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("checks once at startup without downloading and emits a local notice", async () => {
  vi.mocked(checkUpdates).mockResolvedValue({
    status: "available",
    version: "0.2.0",
    notes: "- Fixed",
  });
  const available = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <UpdateSettings available unsavedSettings={false} autoCheck onAvailable={available} />,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Version 0.2.0 is available."));
    expect(checkUpdates).toHaveBeenCalledOnce();
    expect(downloadUpdate).not.toHaveBeenCalled();
    expect(installUpdate).not.toHaveBeenCalled();
    expect(available).toHaveBeenLastCalledWith(true);
    expect(toastForeground).toHaveBeenCalledWith(
      "Desktop version 0.2.0 is available. Open Updates to review it.",
      "info",
      false,
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports an automatic desktop check failure as a local notice", async () => {
  vi.mocked(checkUpdates).mockRejectedValue(new Error("Feed unavailable"));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<UpdateSettings available unsavedSettings={false} autoCheck />),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Cannot check update: Feed unavailable"),
    );
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot check update: Feed unavailable",
      "error",
      false,
    );
    expect(downloadUpdate).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("explains unsupported updates without showing an automatic error", async () => {
  vi.mocked(checkUpdates).mockResolvedValue({ status: "unsupported" });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<UpdateSettings available unsavedSettings={false} autoCheck />),
    );
    await vi.waitFor(() =>
      expect(container.textContent).toContain("Self-updating requires a Velopack package."),
    );
    expect(button(container, "Check for updates").getAttribute("aria-disabled")).toBe("true");
    await act(async () => button(container, "Check for updates").click());
    expect(checkUpdates).toHaveBeenCalledOnce();
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not duplicate the startup check in Strict Mode", async () => {
  vi.mocked(checkUpdates).mockResolvedValue({ status: "no-update" });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <StrictMode>
          <UpdateSettings available={false} unsavedSettings={false} autoCheck />
        </StrictMode>,
      ),
    );
    await vi.waitFor(() => expect(container.textContent).toContain("Goldfinch is up to date."));
    expect(checkUpdates).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports native errors and permits retrying a failed download", async () => {
  vi.mocked(checkUpdates).mockResolvedValue({ status: "available", version: "0.1.1", notes: "" });
  vi.mocked(downloadUpdate).mockRejectedValueOnce("Access denied").mockResolvedValueOnce();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<UpdateSettings available unsavedSettings={false} />));
    await act(async () => button(container, "Check for updates").click());
    await act(async () => button(container, "Download update").click());
    expect(container.textContent).toContain("Cannot download update: Access denied");
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot download update: Access denied",
      "error",
      false,
    );
    expect(button(container, "Install and restart").getAttribute("aria-disabled")).toBe("true");
    await act(async () => button(container, "Download update").click());
    expect(button(container, "Install and restart").getAttribute("aria-disabled")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("checks the selected desktop channel and clears a previous result when it changes", async () => {
  vi.mocked(checkUpdates).mockResolvedValue({
    status: "available",
    version: "0.2.0-beta.1",
    notes: "",
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<UpdateSettings available unsavedSettings={false} />));
    const channel = container.querySelector<HTMLSelectElement>("#desktop-update-channel");
    if (!channel) throw new Error("Missing desktop release channel.");
    await act(async () => button(container, "Check for updates").click());
    expect(checkUpdates).toHaveBeenLastCalledWith(undefined);
    expect(button(container, "Download update").getAttribute("aria-disabled")).toBe("false");
    await act(async () => {
      channel.value = "prerelease";
      channel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(button(container, "Download update").getAttribute("aria-disabled")).toBe("true");
    await act(async () => button(container, "Check for updates").click());
    expect(checkUpdates).toHaveBeenLastCalledWith(true);
    await act(async () => {
      channel.value = "stable";
      channel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => button(container, "Check for updates").click());
    expect(checkUpdates).toHaveBeenLastCalledWith(false);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports that a downloaded update requires Local before installation", async () => {
  vi.mocked(checkUpdates).mockResolvedValue({ status: "available", version: "0.1.1", notes: "" });
  vi.mocked(downloadUpdate).mockResolvedValue();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <UpdateSettings
          available
          unsavedSettings={false}
          installUnavailableReason="Select Local before installing a desktop update."
        />,
      ),
    );
    await act(async () => button(container, "Check for updates").click());
    await act(async () => button(container, "Download update").click());
    expect(container.textContent).toContain(
      "Update downloaded. Select Local before installing a desktop update.",
    );
    expect(button(container, "Install and restart").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports a pending check and does not start another action", async () => {
  let resolve!: (result: { status: "no-update" }) => void;
  vi.mocked(checkUpdates).mockReturnValueOnce(
    new Promise((complete) => {
      resolve = complete;
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<UpdateSettings available unsavedSettings={false} />));
    await act(async () => button(container, "Check for updates").click());
    expect(container.textContent).toContain("Checking for updates...");
    await act(async () => button(container, "Check for updates").click());
    await act(async () => button(container, "Download update").click());
    expect(checkUpdates).toHaveBeenCalledTimes(1);
    expect(downloadUpdate).not.toHaveBeenCalled();
    await act(async () => resolve({ status: "no-update" }));
    expect(container.textContent).toContain("Goldfinch is up to date.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
