// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { SessionVisit } from "contracts";
import { loadSessionVisits } from "../../conversation/conversation";
import { toastForeground } from "../../feedback/foreground-toast";
import { useSessionVisits } from "./use-session-visits";

vi.mock("../../conversation/conversation", () => ({ loadSessionVisits: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Display({ enabled, sessionFile }: { enabled: boolean; sessionFile: string }) {
  const recent = useSessionVisits(enabled, sessionFile);
  return (
    <>
      <p>{recent.visits?.map((visit) => visit.sessionFile).join(",") ?? "loading"}</p>
      {recent.error && <p>{recent.error}</p>}
      <button onClick={recent.retry}>Retry</button>
    </>
  );
}

it("ignores stale requests, retries errors, and reloads after reconnecting", async () => {
  let resolveFirst!: (visits: SessionVisit[]) => void;
  const load = vi.mocked(loadSessionVisits);
  load
    .mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error("Visit store unavailable"))
    .mockResolvedValueOnce([{ cwd: "C:\\project", sessionFile: "new" }])
    .mockResolvedValueOnce([{ cwd: "C:\\project", sessionFile: "reconnected" }]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Display enabled sessionFile="old" />));
    await act(async () => root.render(<Display enabled sessionFile="new" />));
    expect(container.textContent).toContain("Visit store unavailable");
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Cannot load recent sessions: Visit store unavailable",
      "error",
    );
    await act(async () => resolveFirst([{ cwd: "C:\\project", sessionFile: "stale" }]));
    expect(container.textContent).not.toContain("stale");
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toContain("new");
    expect(container.textContent).not.toContain("Visit store unavailable");
    await act(async () => root.render(<Display enabled={false} sessionFile="new" />));
    await act(async () => root.render(<Display enabled sessionFile="new" />));
    expect(container.textContent).toContain("reconnected");
    expect(load).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("does not report a failure from a superseded request", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(loadSessionVisits)
    .mockReturnValueOnce(new Promise((_, fail) => (reject = fail)))
    .mockResolvedValueOnce([]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Display enabled sessionFile="old" />));
    await act(async () => root.render(<Display enabled sessionFile="new" />));
    expect(loadSessionVisits).toHaveBeenCalledTimes(2);
    await act(async () => reject(new Error("Stale failure")));
    expect(container.textContent).not.toContain("Stale failure");
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
