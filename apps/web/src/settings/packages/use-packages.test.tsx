// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { inspectPackages, readPackageOperation, startPackageOperation } from "./package-api";
import { usePackages } from "./use-packages";
import { toastForeground } from "../../feedback/foreground-toast";
import { announceForeground } from "../../feedback/foreground-announcement";

vi.mock("./package-api", () => ({
  inspectPackages: vi.fn(),
  readPackageOperation: vi.fn(),
  startPackageOperation: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => vi.resetAllMocks());

function fixture() {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let state!: ReturnType<typeof usePackages>;
  function Harness({ sessionId }: { sessionId?: string }) {
    state = usePackages(sessionId, true);
    return null;
  }
  return {
    get state() {
      return state;
    },
    render: async (sessionId?: string) =>
      act(async () => root.render(<Harness sessionId={sessionId} />)),
    dispose: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

it("retains a failed-start uncertainty until the user reloads", async () => {
  vi.mocked(readPackageOperation).mockResolvedValue(null);
  vi.mocked(inspectPackages).mockImplementation(async (target) => ({
    target,
    revision: "one",
    projectTrusted: null,
    offline: false,
    packages: [],
  }));
  vi.mocked(startPackageOperation).mockRejectedValue(new Error("Connection lost"));
  const app = fixture();
  try {
    await app.render();
    await act(async () => app.state.openDialog());
    await act(async () => app.state.setSource("npm:example"));
    await act(async () => app.state.install());
    expect(app.state.uncertain).toBe(true);
    expect(app.state.locked).toBe(true);
    expect(app.state.error).toContain("outcome is unconfirmed");
    await act(async () => app.state.reload());
    expect(app.state.uncertain).toBe(false);
    expect(startPackageOperation).toHaveBeenCalledTimes(1);
  } finally {
    await app.dispose();
  }
});

it("disables package changes when the selected conversation changes", async () => {
  vi.mocked(readPackageOperation).mockResolvedValue(null);
  vi.mocked(inspectPackages).mockImplementation(async (target) => ({
    target,
    revision: "one",
    projectTrusted: true,
    offline: false,
    packages: [],
  }));
  const app = fixture();
  try {
    await app.render("one");
    await act(async () => app.state.openDialog());
    expect(app.state.locked).toBe(false);
    await app.render("two");
    expect(app.state.selectedChanged).toBe(true);
    expect(app.state.locked).toBe(true);
    await act(async () => app.state.reload());
    expect(app.state.inspection?.target.project).toEqual({ kind: "selected", sessionId: "two" });
    expect(app.state.locked).toBe(false);
  } finally {
    await app.dispose();
  }
});

it("ignores an older poll that returns after a new operation starts", async () => {
  vi.useFakeTimers();
  let release!: (value: null) => void;
  const delayed = new Promise<null>((resolve) => (release = resolve));
  vi.mocked(readPackageOperation).mockResolvedValueOnce(null).mockReturnValueOnce(delayed);
  vi.mocked(inspectPackages).mockImplementation(async (target) => ({
    target,
    revision: "one",
    projectTrusted: null,
    offline: false,
    packages: [],
  }));
  vi.mocked(startPackageOperation).mockResolvedValue({
    id: "new",
    action: "install",
    status: "running",
    message: "",
    progress: [],
  });

  const app = fixture();
  try {
    await app.render();
    await act(async () => app.state.openDialog());
    expect(announceForeground).toHaveBeenCalledWith("Package declarations loaded.");
    await act(async () => app.state.setSource("npm:example"));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    await act(async () => app.state.install());
    expect(announceForeground).toHaveBeenCalledWith("Package operation started.");
    await act(async () => release(null));
    expect(app.state.operation?.id).toBe("new");
    expect(app.state.operation?.status).toBe("running");
    expect(app.state.locked).toBe(true);
  } finally {
    await app.dispose();
    vi.useRealTimers();
  }
});

it("reports a polling failure once until operation status recovers", async () => {
  vi.useFakeTimers();
  vi.mocked(toastForeground).mockReturnValue(true);
  vi.mocked(readPackageOperation)
    .mockRejectedValueOnce(new Error("Poll failed"))
    .mockRejectedValueOnce(new Error("Poll failed again"))
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("Poll failed later"));
  vi.mocked(inspectPackages).mockImplementation(async (target) => ({
    target,
    revision: "one",
    projectTrusted: null,
    offline: false,
    packages: [],
  }));
  const app = fixture();
  try {
    await app.render();
    await act(async () => app.state.openDialog());
    expect(app.state.pollError).toBe("Poll failed");
    expect(app.state.locked).toBe(true);
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot read package operation. Package changes are disabled until operation status is available.",
      "error",
    );
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(toastForeground).toHaveBeenCalledTimes(1);
    expect(app.state.pollError).toBe("Poll failed again");
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(app.state.pollError).toBe("");
    expect(app.state.locked).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(toastForeground).toHaveBeenCalledTimes(2);
  } finally {
    await app.dispose();
    vi.useRealTimers();
  }
});

it("does not announce a deferred polling error after recovery or closing", async () => {
  vi.useFakeTimers();
  vi.mocked(toastForeground).mockReturnValue(false);
  vi.mocked(readPackageOperation)
    .mockRejectedValueOnce(new Error("Poll failed"))
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("Poll failed again"));
  vi.mocked(inspectPackages).mockImplementation(async (target) => ({
    target,
    revision: "one",
    projectTrusted: null,
    offline: false,
    packages: [],
  }));
  const app = fixture();
  try {
    await app.render();
    await act(async () => app.state.openDialog());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    vi.mocked(toastForeground).mockClear().mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).not.toHaveBeenCalled();
    vi.mocked(toastForeground).mockReturnValue(false);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(app.state.pollError).toBe("Poll failed again");
    await act(async () => app.state.close());
    vi.mocked(toastForeground).mockClear().mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await app.dispose();
    vi.useRealTimers();
  }
});
