// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { loadModels, setModelScope } from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { installQuitDraftBridge } from "../../platform/quit-draft";
import { createSessionReferences } from "../session-references";
import { SessionReferencesProvider } from "../session-references-provider";
import { SessionModelScope, type SessionModelScopeControl } from "./session-model-scope";

vi.mock("../../conversation/conversation", () => ({ loadModels: vi.fn(), setModelScope: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("edits a session scope, persists explicitly, and reports uncertain failures", async () => {
  const first = { provider: "first", id: "one", name: "One" };
  const second = { provider: "second", id: "two", name: "Two" };
  vi.mocked(loadModels).mockResolvedValue({ all: [first, second], scoped: [first] });
  vi.mocked(setModelScope).mockResolvedValue(undefined);
  const control = createRef<SessionModelScopeControl>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const show = () => control.current!.show("session", undefined, () => true);
  const button = (text: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing ${text}`);
    return found;
  };
  const checkbox = (index: number) => {
    const found = document.querySelector<HTMLInputElement>(`#scope-model-${index}`);
    if (!found) throw new Error(`Missing model ${index}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(<SessionModelScope sessionId="session" controlRef={control} />),
    );
    expect(control.current!.show("other", undefined, () => true)).toBe(false);
    await expect(control.current!.show("session", "extra", () => true)).rejects.toThrow(
      "/scoped-models takes no arguments",
    );
    vi.mocked(loadModels).mockRejectedValueOnce(new Error("Catalog unavailable"));
    await expect(show()).rejects.toThrow("Catalog unavailable");
    let deliver!: (catalog: Awaited<ReturnType<typeof loadModels>>) => void;
    vi.mocked(loadModels).mockReturnValueOnce(new Promise((resolve) => (deliver = resolve)));
    let current = true;
    const loading = control.current!.show("session", undefined, () => current);
    expect(announceForeground).toHaveBeenCalledWith("Loading models.");
    current = false;
    deliver({ all: [first, second], scoped: [first] });
    await expect(loading).rejects.toThrow("conversation or draft changed");
    await act(async () => {
      await show();
    });
    expect(checkbox(0).checked).toBe(true);
    expect(checkbox(1).checked).toBe(false);
    expect(document.body.textContent).toContain("project settings can override");
    await act(async () => checkbox(0).click());
    expect(unavailable(button("Apply to session"))).toBe(true);
    expect(document.body.textContent).toContain("Select at least one model");
    expect(document.querySelector('[role="status"]')).toBeNull();
    expect(announceForeground).toHaveBeenCalledWith("Select at least one model.");
    await act(async () => checkbox(1).click());
    await act(async () => button("Apply to session").click());
    expect(setModelScope).toHaveBeenLastCalledWith({
      sessionId: "session",
      models: [{ provider: "second", id: "two" }],
      persist: false,
    });
    expect(announceForeground).toHaveBeenCalledWith("Model scope applied to this session.");
    await act(async () => {
      await show();
    });
    await act(async () => checkbox(1).click());
    await act(async () => button("Save to Pi settings").click());
    expect(setModelScope).toHaveBeenLastCalledWith({
      sessionId: "session",
      models: null,
      persist: true,
    });
    await act(async () => {
      await show();
    });
    const calls = vi.mocked(setModelScope).mock.calls.length;
    await act(async () => button("Cancel").click());
    expect(setModelScope).toHaveBeenCalledTimes(calls);
    await act(async () => {
      await show();
    });
    vi.mocked(setModelScope).mockRejectedValueOnce(new Error("Connection lost"));
    await act(async () => button("Save to Pi settings").click());
    expect(document.body.textContent).toContain("check before retrying");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledWith(
      "Connection lost Close and reopen model scope to check before retrying.",
      "error",
    );
    expect(unavailable(button("Save to Pi settings"))).toBe(true);
    await act(async () => button("Cancel").click());
    await act(async () => {
      await show();
    });
    let finish!: () => void;
    vi.mocked(setModelScope).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await act(async () => button("Save to Pi settings").click());
    const reply = vi.fn().mockResolvedValue(undefined);
    const uninstall = installQuitDraftBridge(reply);
    try {
      await act(async () =>
        window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
      );
      await vi.waitFor(() =>
        expect(reply).toHaveBeenCalledWith(
          "quit",
          "Wait for the model scope change to finish.",
          [],
        ),
      );
    } finally {
      uninstall();
    }
    await act(async () => finish());
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("filters models without losing the order or selection", async () => {
  const all = ["one", "two", "three", "four"].map((id) => ({
    provider: "fixture",
    id,
    name: id,
    ...(id === "two" ? { label: "hf cache" } : {}),
  }));
  vi.mocked(loadModels).mockResolvedValue({ all, scoped: [all[2]!, all[0]!] });
  vi.mocked(setModelScope).mockResolvedValue(undefined);
  const control = createRef<SessionModelScopeControl>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<SessionModelScope sessionId="session" controlRef={control} />),
    );
    await act(async () => {
      await control.current!.show("session", undefined, () => true);
    });

    const search = document.querySelector<HTMLInputElement>("#scope-search");
    if (!search) throw new Error("Missing model search");
    const type = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
          search,
          value,
        );
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("absent");
    expect(document.body.textContent).toContain("No matching models.");
    await vi.waitFor(() =>
      expect(announceForeground).toHaveBeenLastCalledWith("No matching models."),
    );
    await type("hf cache");
    await vi.waitFor(() => expect(announceForeground).toHaveBeenLastCalledWith("1 model found."));
    expect(document.body.textContent).not.toContain("No matching models.");
    expect(document.querySelector("#scope-model-0")).toBeNull();
    // The same fuzzy matching as /model: letters need not be adjacent.
    await type("fxtwo");
    expect(document.querySelectorAll('[id^="scope-model-"]')).toHaveLength(1);
    const second = document.querySelector<HTMLInputElement>("#scope-model-1");
    if (!second) throw new Error("Missing filtered model");
    await act(async () => second.click());
    const apply = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Apply to session",
    );
    if (!apply) throw new Error("Missing apply button");
    await act(async () => apply.click());
    expect(setModelScope).toHaveBeenCalledWith({
      sessionId: "session",
      models: [all[2], all[0], all[1]].map(({ provider, id }) => ({ provider, id })),
      persist: false,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("names the originating session when a scope change fails after switching", async () => {
  const model = { provider: "fixture", id: "one", name: "One" };
  vi.mocked(loadModels).mockResolvedValue({ all: [model], scoped: [model] });
  let reject!: (error: Error) => void;
  vi.mocked(setModelScope).mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
  const control = createRef<SessionModelScopeControl>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const references = createSessionReferences();
  const original = {
    sessionId: "session",
    name: "Original",
    cwd: "C:\\project",
    status: "ready" as const,
    idle: true,
    waiting: false,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  references.setConversation({ type: "conversation-state", session: original });
  try {
    await act(async () =>
      root.render(
        <SessionReferencesProvider references={references}>
          <SessionModelScope key="one" sessionId="session" controlRef={control} />
        </SessionReferencesProvider>,
      ),
    );
    await act(async () => {
      await control.current!.show("session", undefined, () => true);
    });
    const apply = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Apply to session",
    );
    if (!apply) throw new Error("Missing apply button");
    await act(async () => apply.click());
    references.setConversation({
      type: "conversation-state",
      session: { ...original, sessionId: "other" },
      background: [{ ...original, name: "Renamed" }],
    });
    await act(async () =>
      root.render(
        <SessionReferencesProvider references={references}>
          <SessionModelScope key="two" sessionId="other" controlRef={control} />
        </SessionReferencesProvider>,
      ),
    );
    await act(async () => reject(new Error("Connection lost")));
    expect(toastForeground).toHaveBeenCalledWith(
      "Session Renamed: Connection lost Close and reopen model scope to check before retrying.",
      "error",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
