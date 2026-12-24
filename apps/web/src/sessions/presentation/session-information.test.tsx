// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { loadPiChangelog, loadSessionStats } from "../../conversation/conversation";
import { SessionInformation, type SessionInformationControl } from "./session-information";
import { sessionStatisticsExtras } from "../../test/session-statistics-fixture";
import { announceForeground } from "../../feedback/foreground-announcement";

vi.mock(import("../../feedback/foreground-announcement"), async (importOriginal) => ({
  ...(await importOriginal()),
  announceForeground: vi.fn(),
}));
vi.mock("../../conversation/conversation", () => ({
  loadSessionStats: vi.fn(),
  loadPiChangelog: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("presents cache and model statistics without claiming unknown prices are zero", async () => {
  vi.mocked(loadSessionStats).mockResolvedValue({
    ...sessionStatisticsExtras,
    sessionId: "session",
    userMessages: 1,
    assistantMessages: 2,
    toolCalls: 1,
    toolResults: 1,
    totalMessages: 4,
    tokens: { input: 1000, output: 100, cacheRead: 500, cacheWrite: 100, total: 1700 },
    cost: 0.25,
    usageBreakdown: [
      { key: "provider/model", tokens: 1600, cost: 0.25, costKnown: true },
      { key: "Tools/summaries", tokens: 100, cost: 0, costKnown: false },
    ],
    cacheRebilling: { missedTokens: 2000, missedCost: 0, missCount: 1, costKnown: false },
    cacheWarming: {
      mode: "idle",
      state: "inactive",
      reason: "waiting",
      missCost: 0.02,
      warmCost: 0.01,
    },
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const control = createRef<SessionInformationControl>();
  try {
    await act(async () =>
      root.render(<SessionInformation sessionId="session" controlRef={control} />),
    );
    await act(async () => {
      await control.current?.show("session", "session", undefined, () => true);
    });
    expect(announceForeground).toHaveBeenCalledWith("Loading session information.");
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.querySelector("h2")?.textContent).toBe("Session statistics");
    const fields = Object.fromEntries(
      [...(dialog?.querySelectorAll("dt") ?? [])].map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent,
      ]),
    );
    expect(fields["Prompt input tokens"]).toBe("1600");
    expect(fields["Cache hit rate"]).toBe("31.3%");
    expect(fields["Cache warming mode"]).toBe("idle");
    expect(fields["Cache warming status"]).toBe("inactive; waiting");
    expect(fields["Cache miss penalty estimate"]).toBe("$0.02 USD");
    expect(fields["Usage: provider/model"]).toBe("1600 tokens; $0.25 USD");
    expect(fields["Usage: Tools/summaries"]).toBe(
      "100 tokens; Unavailable (pricing not confirmed)",
    );
    expect(fields["Pi cost estimate"]).toContain("partial; some pricing unavailable");
    expect(fields["Estimated cache re-billing"]).toContain("Unavailable (pricing not confirmed)");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("keeps release-notes code identifiable and copyable", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  vi.mocked(loadPiChangelog).mockResolvedValue("## [1.0.0]\n\n```js\nexample()\n```");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const control = createRef<SessionInformationControl>();
  try {
    await act(async () =>
      root.render(<SessionInformation sessionId="session" controlRef={control} />),
    );
    await act(async () => {
      await control.current?.show("session", "changelog", undefined, () => true);
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(
      dialog?.querySelector(
        '[role="region"][aria-label="Code block at line 3 in Pi release notes"]',
      ),
    ).not.toBeNull();
    const copy = dialog?.querySelector<HTMLButtonElement>(
      '[aria-label="Copy code block at line 3 in Pi release notes"]',
    );
    if (!copy) throw new Error("Missing release-notes copy button");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith("example()\n");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});
