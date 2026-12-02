// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { inspectPackages, readPackageOperation, startPackageOperation } from "./package-api";
import { PackageManagerDialog } from "./package-manager-dialog";

vi.mock("./package-api", () => ({
  inspectPackages: vi.fn(),
  readPackageOperation: vi.fn(),
  startPackageOperation: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => vi.resetAllMocks());

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

it("shows every affected scope before an explicit update", async () => {
  vi.mocked(readPackageOperation).mockResolvedValue(null);
  vi.mocked(inspectPackages).mockImplementation(async (target) => ({
    target,
    projectTrusted: true,
    revision: "revision",
    offline: false,
    packages: [
      { source: "npm:personal", scope: "user", filtered: false },
      { source: "git:project", scope: "project", filtered: true },
    ],
  }));
  vi.mocked(startPackageOperation).mockResolvedValue({
    id: "one",
    action: "update",
    status: "running",
    message: "",
    progress: [],
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(<PackageManagerDialog sessionId="session" available desktopAvailable />),
    );
    await act(async () => button("Manage Pi packages").click());
    button("Review package updates").focus();
    await act(async () => button("Review package updates").click());
    expect(document.activeElement?.textContent).toBe("Update Pi packages?");
    expect(document.body.textContent).toContain("Personal: npm:personal");
    expect(document.body.textContent).toContain("Project: git:project");
    expect(document.body.textContent).toContain("pinned npm versions are skipped");
    expect(startPackageOperation).not.toHaveBeenCalled();
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(button("Review package updates"));
    await act(async () => button("Review package updates").click());
    await act(async () => button("Update packages").click());
    expect(startPackageOperation).toHaveBeenCalledWith({
      action: "update",
      target: { scope: "global", project: { kind: "selected", sessionId: "session" } },
      revision: "revision",
    });
    expect(button("Review package updates").disabled).toBe(true);
    expect(document.body.textContent).toContain("Package operation: running");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("blocks writes to an untrusted project and does not invent a project list", async () => {
  vi.mocked(readPackageOperation).mockResolvedValue(null);
  vi.mocked(inspectPackages).mockImplementation(async (target) => ({
    target,
    projectTrusted: false,
    revision: "revision",
    offline: true,
    packages: [{ source: "npm:personal", scope: "user", filtered: false }],
  }));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(<PackageManagerDialog sessionId="session" available desktopAvailable />),
    );
    await act(async () => button("Manage Pi packages").click());
    const scope = document.querySelector<HTMLSelectElement>("#package-scope")!;
    await act(async () => {
      scope.value = "selected";
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("Untrusted project declarations are not loaded");
    expect(document.body.textContent).toContain("Trust this project before changing");
    expect(button("Install package").disabled).toBe(true);
    expect(button("Review package updates").disabled).toBe(true);
    expect(startPackageOperation).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
