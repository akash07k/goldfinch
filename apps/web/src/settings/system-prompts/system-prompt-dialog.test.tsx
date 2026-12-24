// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { HttpError } from "../../platform/http";
import { installQuitDraftBridge } from "../../platform/quit-draft";
import { changeSystemPrompt, loadSystemPrompt } from "./system-prompt-api";
import { SystemPromptDialog } from "./system-prompt-dialog";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("./system-prompt-api", () => ({
  loadSystemPrompt: vi.fn(),
  changeSystemPrompt: vi.fn(),
  loadEffectiveSystemPrompt: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => vi.resetAllMocks());

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

it("preserves a global prompt draft on conflict and requires confirmation to discard it", async () => {
  vi.mocked(loadSystemPrompt).mockResolvedValue({
    scope: "global",
    file: "replacement",
    path: "SYSTEM.md",
    revision: "old",
    content: null,
    linked: false,
    activeTrusted: null,
  });
  vi.mocked(changeSystemPrompt).mockRejectedValueOnce(
    new HttpError("The prompt file changed.", 409, "system-prompt-conflict"),
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    expect(announceForeground).toHaveBeenLastCalledWith("Prompt file loaded.");
    expect(document.body.textContent).toContain("Missing");
    const text = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!text) throw new Error("Missing prompt input");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Keep this draft", text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save prompt").click());
    expect(document.body.textContent).toContain("The prompt file changed.");
    expect(toastForeground).toHaveBeenCalledWith("The prompt file changed.", "error");
    expect(announceForeground).not.toHaveBeenCalledWith("The prompt file changed.");
    expect(text.value).toBe("Keep this draft");
    expect(changeSystemPrompt).toHaveBeenCalledWith(
      expect.objectContaining({ action: "save", revision: "old", content: "Keep this draft" }),
    );
    const close = button("Close prompt editor");
    close.focus();
    await act(async () => close.click());
    expect(document.body.textContent).toContain("Discard the unsaved draft?");
    button("Keep editing").focus();
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector<HTMLTextAreaElement>("#system-prompt-content")?.value).toBe(
      "Keep this draft",
    );
    expect(document.activeElement).toBe(close);
    text.focus();
    await act(async () =>
      text.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(button("Keep editing"));
    expect(
      button("Keep editing")
        .getAttribute("aria-describedby")
        ?.split(" ")
        .map((id) => document.getElementById(id)?.textContent),
    ).toEqual(["Discard the unsaved draft?", "Copy anything you want to keep before continuing."]);
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(text);
    expect(text.value).toBe("Keep this draft");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("keeps a draft when the write outcome is uncertain and blocks quitting", async () => {
  vi.mocked(loadSystemPrompt).mockResolvedValue({
    scope: "global",
    file: "replacement",
    path: "SYSTEM.md",
    revision: "a",
    content: "",
    linked: false,
    activeTrusted: null,
  });
  vi.mocked(changeSystemPrompt).mockRejectedValue(new Error("Connection lost."));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const reply = vi.fn().mockResolvedValue(undefined);
  const removeBridge = installQuitDraftBridge(reply);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    const text = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!text) throw new Error("Missing prompt input");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Unsaved", text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save prompt").click());
    expect(text.value).toBe("Unsaved");
    expect(unavailable(button("Save prompt"))).toBe(true);
    expect(document.body.textContent).toContain("The outcome is unconfirmed");
    await act(async () => {
      window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit-1" }));
    });
    expect(reply).toHaveBeenCalledWith(
      "quit-1",
      "Save or discard the system prompt draft before quitting.",
      [],
    );
    window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit-1" }));
  } finally {
    removeBridge();
    await act(async () => root.unmount());
    element.remove();
  }
});

it("confirms linked-file removal without deleting its target", async () => {
  vi.mocked(loadSystemPrompt)
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "a",
      content: "existing",
      linked: true,
      activeTrusted: null,
    })
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "b",
      content: null,
      linked: false,
      activeTrusted: null,
    });
  vi.mocked(changeSystemPrompt).mockResolvedValue(undefined);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    await act(async () => button("Remove prompt file").click());
    expect(document.body.textContent).toContain(
      "The symbolic link will be removed; its target will remain.",
    );
    expect(changeSystemPrompt).not.toHaveBeenCalled();
    await act(async () => button("Remove file").click());
    expect(changeSystemPrompt).toHaveBeenCalledWith({
      scope: "global",
      file: "replacement",
      action: "remove",
      revision: "a",
    });
    expect(document.body.textContent).toContain("Missing");
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Prompt file removed. Reload an open conversation to apply the change.",
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("loads project files for the selected session and protects drafts when it changes", async () => {
  vi.mocked(loadSystemPrompt)
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "a",
      content: "global",
      linked: false,
      activeTrusted: null,
    })
    .mockResolvedValueOnce({
      scope: "project",
      file: "replacement",
      sessionId: "first",
      path: ".pi\\SYSTEM.md",
      revision: "b",
      content: "",
      linked: false,
      activeTrusted: false,
    })
    .mockResolvedValueOnce({
      scope: "project",
      file: "append",
      sessionId: "first",
      path: ".pi\\APPEND_SYSTEM.md",
      revision: "c",
      content: "append",
      linked: false,
      activeTrusted: false,
    });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available sessionId="first" />));
    await act(async () => button("Edit system prompts").click());
    const scope = document.querySelector<HTMLSelectElement>("#prompt-scope");
    const file = document.querySelector<HTMLSelectElement>("#prompt-file");
    if (!scope || !file) throw new Error("Missing file selectors");
    await act(async () => {
      scope.value = "project";
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.body.textContent).toContain("saving does not grant trust");
    expect(document.body.textContent).toContain("Exists");
    await act(async () => {
      file.value = "append";
      file.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(loadSystemPrompt).toHaveBeenLastCalledWith({
      scope: "project",
      file: "append",
      sessionId: "first",
    });
    const text = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!text) throw new Error("Missing prompt input");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "project draft", text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => root.render(<SystemPromptDialog available sessionId="second" />));
    expect(text.value).toBe("project draft");
    expect(document.body.textContent).toContain("selected conversation changed");
    expect(unavailable(button("Save prompt"))).toBe(true);
    expect(unavailable(scope)).toBe(true);
    await act(async () => root.render(<SystemPromptDialog available={false} sessionId="second" />));
    expect(unavailable(text)).toBe(false);
    expect(document.body.textContent).toContain("Reconnect before changing prompt files");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("keeps the file selectors usable while loading and lets a newer choice win", async () => {
  const pending: (() => void)[] = [];
  vi.mocked(loadSystemPrompt).mockImplementation((selection) => {
    const result = {
      ...selection,
      path: `${selection.file}.md`,
      revision: "a",
      content: selection.file,
      linked: false,
      activeTrusted: null,
    };
    if (vi.mocked(loadSystemPrompt).mock.calls.length === 1) return Promise.resolve(result);
    return new Promise((resolve) => pending.push(() => resolve(result)));
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    const file = document.querySelector<HTMLSelectElement>("#prompt-file")!;
    const choose = (value: string) =>
      act(async () => {
        file.value = value;
        file.dispatchEvent(new Event("change", { bubbles: true }));
      });
    await choose("append");
    expect(unavailable(file)).toBe(false);
    expect(file.value).toBe("append");
    await choose("replacement");
    expect(file.value).toBe("replacement");
    await act(async () => pending[1]!());
    await act(async () => pending[0]!());
    expect(file.value).toBe("replacement");
    expect(document.querySelector<HTMLTextAreaElement>("#system-prompt-content")?.value).toBe(
      "replacement",
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("preserves the draft when saving succeeds but reloading the file fails", async () => {
  vi.mocked(loadSystemPrompt)
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "a",
      content: "",
      linked: false,
      activeTrusted: null,
    })
    .mockRejectedValueOnce(new Error("Cannot reload."));
  vi.mocked(changeSystemPrompt).mockResolvedValue(undefined);
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    const text = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!text) throw new Error("Missing prompt input");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "saved draft", text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save prompt").click());
    expect(text.value).toBe("saved draft");
    expect(unavailable(button("Save prompt"))).toBe(true);
    expect(document.body.textContent).toContain(
      "The change succeeded, but the file could not be reloaded.",
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("announces an explicitly reloaded prompt file", async () => {
  vi.mocked(loadSystemPrompt).mockResolvedValue({
    scope: "global",
    file: "replacement",
    path: "SYSTEM.md",
    revision: "a",
    content: "prompt",
    linked: false,
    activeTrusted: null,
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    vi.mocked(announceForeground).mockClear();
    await act(async () => button("Reload file").click());
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Prompt file reloaded.");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("reports a prompt reload failure without announcing success", async () => {
  vi.mocked(loadSystemPrompt)
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "a",
      content: "prompt",
      linked: false,
      activeTrusted: null,
    })
    .mockRejectedValueOnce(new Error("Cannot reload prompt."));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    vi.mocked(announceForeground).mockClear();
    await act(async () => button("Reload file").click());
    expect(announceForeground).not.toHaveBeenCalledWith("Prompt file reloaded.");
    expect(toastForeground).toHaveBeenCalledWith("Cannot reload prompt.", "error");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it.each(["button", "Escape"] as const)(
  "closes a pending read with %s and ignores its late result after reopening",
  async (method) => {
    const pending: {
      resolve: (value: Awaited<ReturnType<typeof loadSystemPrompt>>) => void;
      reject: (error: Error) => void;
    }[] = [];
    vi.mocked(loadSystemPrompt).mockImplementation(
      () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    );
    const element = document.createElement("div");
    document.body.append(element);
    const root = createRoot(element);
    const snapshot = (content: string) => ({
      scope: "global" as const,
      file: "replacement" as const,
      path: "SYSTEM.md",
      revision: content,
      content,
      linked: false,
      activeTrusted: null,
    });
    try {
      await act(async () => root.render(<SystemPromptDialog available />));
      await act(async () => button("Edit system prompts").click());
      if (method === "button") {
        expect(unavailable(button("Close prompt editor"))).toBe(false);
        await act(async () => button("Close prompt editor").click());
      } else {
        await act(async () =>
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          ),
        );
      }
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await act(async () => button("Edit system prompts").click());
      expect(pending).toHaveLength(2);
      if (method === "button") {
        await act(async () => pending[0]!.resolve(snapshot("obsolete")));
        expect(document.querySelector("#system-prompt-content")).toBeNull();
        expect(document.body.textContent).toContain("Loading prompt file...");
        await act(async () => pending[1]!.resolve(snapshot("current")));
      } else {
        await act(async () => pending[1]!.resolve(snapshot("current")));
        await act(async () => pending[0]!.reject(new Error("Obsolete read failed")));
        expect(toastForeground).not.toHaveBeenCalledWith("Obsolete read failed", "error");
      }
      expect(document.querySelector<HTMLTextAreaElement>("#system-prompt-content")?.value).toBe(
        "current",
      );
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  },
);

it("discards a pending project read when the selected conversation changes", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadSystemPrompt>>) => void;
  vi.mocked(loadSystemPrompt)
    .mockResolvedValueOnce({
      scope: "global",
      file: "replacement",
      path: "SYSTEM.md",
      revision: "global",
      content: "global prompt",
      linked: false,
      activeTrusted: null,
    })
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available sessionId="first" />));
    await act(async () => button("Edit system prompts").click());
    const scope = document.querySelector<HTMLSelectElement>("#prompt-scope");
    if (!scope) throw new Error("Missing scope selector");
    await act(async () => {
      scope.value = "project";
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => root.render(<SystemPromptDialog available sessionId="second" />));
    expect(document.body.textContent).toContain("The selected conversation changed.");
    await act(async () =>
      finish({
        scope: "project",
        sessionId: "first",
        file: "replacement",
        path: ".pi\\SYSTEM.md",
        revision: "old",
        content: "old project prompt",
        linked: false,
        activeTrusted: true,
      }),
    );
    expect(document.querySelector<HTMLTextAreaElement>("#system-prompt-content")?.value).toBe(
      "global prompt",
    );
    expect(scope.value).toBe("global");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("keeps the editor open while a save and its reload are pending", async () => {
  let finishSave!: () => void;
  let finishReload!: (value: Awaited<ReturnType<typeof loadSystemPrompt>>) => void;
  const snapshot = {
    scope: "global" as const,
    file: "replacement" as const,
    path: "SYSTEM.md",
    revision: "a",
    content: "",
    linked: false,
    activeTrusted: null,
  };
  vi.mocked(loadSystemPrompt)
    .mockResolvedValueOnce(snapshot)
    .mockImplementationOnce(() => new Promise((resolve) => (finishReload = resolve)));
  vi.mocked(changeSystemPrompt).mockImplementation(
    () => new Promise((resolve) => (finishSave = resolve)),
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    const text = document.querySelector<HTMLTextAreaElement>("#system-prompt-content");
    if (!text) throw new Error("Missing prompt input");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "draft", text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save prompt").click());
    expect(unavailable(button("Close prompt editor"))).toBe(true);
    await act(async () =>
      text.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    await act(async () => finishSave());
    expect(unavailable(button("Close prompt editor"))).toBe(true);
    await act(async () => finishReload({ ...snapshot, revision: "b", content: "draft" }));
    expect(unavailable(button("Close prompt editor"))).toBe(false);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("ignores a read interrupted by disconnection and allows a retry", async () => {
  const pending: ((value: Awaited<ReturnType<typeof loadSystemPrompt>>) => void)[] = [];
  vi.mocked(loadSystemPrompt).mockImplementation(
    () => new Promise((resolve) => pending.push(resolve)),
  );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const snapshot = {
    scope: "global" as const,
    file: "replacement" as const,
    path: "SYSTEM.md",
    revision: "a",
    content: "current",
    linked: false,
    activeTrusted: null,
  };
  try {
    await act(async () => root.render(<SystemPromptDialog available />));
    await act(async () => button("Edit system prompts").click());
    await act(async () => root.render(<SystemPromptDialog available={false} />));
    expect(document.body.textContent).toContain("Connection changed.");
    await act(async () => root.render(<SystemPromptDialog available />));
    const retry = button("Retry");
    retry.focus();
    await act(async () => retry.click());
    await act(async () => pending[0]!({ ...snapshot, content: "old" }));
    expect(document.querySelector("#system-prompt-content")).toBeNull();
    expect(document.activeElement).toBe(retry);
    await act(async () => pending[1]!(snapshot));
    expect(document.querySelector<HTMLTextAreaElement>("#system-prompt-content")?.value).toBe(
      "current",
    );
    expect(document.activeElement?.textContent).toBe("System prompts");
    expect(document.body.textContent).not.toContain("Connection changed.");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
