// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { EffectiveSystemPrompt } from "contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { notificationDelivery } from "../../notifications/notification-client";
import { createSessionReferences } from "../../sessions/session-references";
import { SessionReferencesProvider } from "../../sessions/session-references-provider";
import { loadEffectiveSystemPrompt } from "./system-prompt-api";
import { EffectiveSystemPromptView } from "./effective-system-prompt";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("./system-prompt-api", () => ({ loadEffectiveSystemPrompt: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function button(name: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent === name,
  );
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

it("shows a read-only snapshot and copies its exact content without reloading", async () => {
  const record = vi.spyOn(notificationDelivery, "record").mockImplementation(() => {});
  const snapshot = { sessionId: "one", text: "Private\nprompt", readAt: 12345 };
  vi.mocked(loadEffectiveSystemPrompt).mockResolvedValue(snapshot);
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("No"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<EffectiveSystemPromptView sessionId="one" available />));
    expect(loadEffectiveSystemPrompt).not.toHaveBeenCalled();
    await act(async () => button("Show current system prompt").click());
    const text = document.querySelector<HTMLTextAreaElement>("#effective-system-prompt");
    if (!text) throw new Error("Missing read-only prompt");
    expect(text.readOnly).toBe(true);
    expect(unavailable(text)).toBe(false);
    expect(text.value).toBe(snapshot.text);
    expect(document.body.textContent).toContain("Conversation one; snapshot taken");
    await act(async () => button("Copy system prompt").click());
    expect(writeText).toHaveBeenCalledWith(snapshot.text);
    expect(toastForeground).toHaveBeenCalledWith("System prompt copied.", "success");
    expect(record).not.toHaveBeenCalled();
    expect(loadEffectiveSystemPrompt).toHaveBeenCalledTimes(1);
    await act(async () => button("Copy system prompt").click());
    expect(document.body.textContent).toContain("Cannot copy the system prompt");
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot copy the system prompt. Copy it manually.",
      "error",
    );
    expect(record).toHaveBeenCalledWith({
      source: "frontend",
      kind: "error",
      message: "Cannot copy the system prompt. Copy it manually.",
    });
    expect(document.querySelector<HTMLTextAreaElement>("#effective-system-prompt")?.value).toBe(
      snapshot.text,
    );
    vi.mocked(loadEffectiveSystemPrompt).mockResolvedValueOnce({
      sessionId: "one",
      text: "Refreshed",
      readAt: 20000,
    });
    await act(async () => button("Refresh current system prompt").click());
    expect(document.querySelector<HTMLTextAreaElement>("#effective-system-prompt")?.value).toBe(
      "Refreshed",
    );
    expect(loadEffectiveSystemPrompt).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    record.mockRestore();
  }
});

it("names the conversation when its session name is known", async () => {
  vi.mocked(loadEffectiveSystemPrompt).mockResolvedValue({
    sessionId: "one",
    text: "prompt",
    readAt: 1,
  });
  const references = createSessionReferences();
  references.setConversation({
    type: "conversation-state",
    session: null,
    background: [{ sessionId: "one", name: "Release notes" }],
  } as unknown as Parameters<typeof references.setConversation>[0]);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionReferencesProvider references={references}>
          <EffectiveSystemPromptView sessionId="one" available />
        </SessionReferencesProvider>,
      ),
    );
    await act(async () => button("Show current system prompt").click());
    expect(document.body.textContent).toContain("Conversation Release notes; snapshot taken");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("hides a displayed snapshot if the conversation becomes unavailable", async () => {
  vi.mocked(loadEffectiveSystemPrompt).mockResolvedValue({
    sessionId: "one",
    text: "previous snapshot",
    readAt: 1,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<EffectiveSystemPromptView sessionId="one" available />));
    await act(async () => button("Show current system prompt").click());
    await act(async () =>
      root.render(<EffectiveSystemPromptView sessionId="one" available={false} />),
    );
    expect(document.querySelector("#effective-system-prompt")).toBeNull();
    expect(document.body.textContent).toContain("selected conversation is unavailable");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("discards late snapshots after the selected conversation changes", async () => {
  let resolve!: (value: EffectiveSystemPrompt) => void;
  vi.mocked(loadEffectiveSystemPrompt).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<EffectiveSystemPromptView sessionId="one" available />));
    await act(async () => button("Show current system prompt").click());
    await act(async () => root.render(<EffectiveSystemPromptView sessionId="two" available />));
    await act(async () => resolve({ sessionId: "one", text: "old private prompt", readAt: 1 }));
    expect(document.body.textContent).not.toContain("old private prompt");
    expect(document.querySelector("#effective-system-prompt")).toBeNull();
    vi.mocked(loadEffectiveSystemPrompt).mockResolvedValueOnce({
      sessionId: "two",
      text: "new prompt",
      readAt: 2,
    });
    await act(async () => button("Show current system prompt").click());
    expect(document.querySelector<HTMLTextAreaElement>("#effective-system-prompt")?.value).toBe(
      "new prompt",
    );
    await act(async () => root.render(<EffectiveSystemPromptView available />));
    expect(document.querySelector("#effective-system-prompt")).toBeNull();
    expect(document.body.textContent).toContain("Open a conversation");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["stays", "moves"] as const)(
  "focuses a newly shown snapshot without stealing moved focus (%s)",
  async (focus) => {
    let finish!: (value: EffectiveSystemPrompt) => void;
    vi.mocked(loadEffectiveSystemPrompt).mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <>
            <EffectiveSystemPromptView sessionId="one" available />
            <button type="button">Other control</button>
          </>,
        ),
      );
      button("Show current system prompt").focus();
      await act(async () => button("Show current system prompt").click());
      expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Loading current system prompt.");
      if (focus === "moves") button("Other control").focus();
      await act(async () => finish({ sessionId: "one", text: "Private prompt", readAt: 12345 }));
      if (focus === "moves") expect(document.activeElement).toBe(button("Other control"));
      else {
        expect(document.activeElement?.textContent).toContain("snapshot taken");
        expect(document.activeElement?.textContent).not.toContain("Private prompt");
        expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
      }
    } finally {
      await act(async () => root.unmount());
      focused.mockRestore();
      container.remove();
    }
  },
);
