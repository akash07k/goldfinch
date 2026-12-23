// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createDraftRoot as createRoot } from "../../../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
import type { ConversationState, HandoffResult } from "contracts";
import {
  cancelHandoff,
  createHandoffDestination,
  generateHandoff,
  loadConversationSelection,
  loadModels,
  loadSessionCommands,
  loadSessionVisits,
  openConversation,
} from "../../../conversation/conversation";
import { ConversationView } from "../../../conversation/conversation-view";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { toastForeground } from "../../../feedback/foreground-toast";
import { HttpError, setRemoteController, setRemoteMode } from "../../../platform/http";
import { SessionHandoff, type SessionHandoffControl } from "./session-handoff";
import { createSessionReferences } from "../../session-references";
import { SessionReferencesProvider } from "../../session-references-provider";

vi.mock("../../../conversation/conversation", () => ({
  cancelHandoff: vi.fn(),
  createHandoffDestination: vi.fn(),
  generateHandoff: vi.fn(),
  loadConversationSelection: vi.fn(),
  loadModels: vi.fn(),
  loadSessionCommands: vi.fn(),
  loadSessionVisits: vi.fn(),
  openConversation: vi.fn(),
}));
vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const model = { provider: "p", id: "m", name: "Model" };
const session: NonNullable<ConversationState["session"]> = {
  sessionId: "source",
  cwd: "C:\\project",
  sessionFile: "C:\\source.jsonl",
  status: "ready",
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
  model,
  thinkingLevel: "high",
};
const result: HandoffResult = {
  sessionId: "source",
  prompt: "Generated prompt",
  truncated: true,
  sourceSelection: { provider: "p", id: "m", thinkingLevel: "high" },
};
const destination = {
  status: "created" as const,
  sessionId: "next",
  cwd: "C:\\project",
  sessionFile: "C:\\next.jsonl",
};
let dispose: (() => Promise<void>) | undefined;
afterEach(async () => {
  await dispose?.();
  dispose = undefined;
  setRemoteMode(false);
  vi.resetAllMocks();
  document.getElementById("conversation-draft")?.remove();
});

function addComposer() {
  const composer = document.body.appendChild(document.createElement("textarea"));
  composer.id = "conversation-draft";
  return composer;
}

async function setup() {
  vi.mocked(loadModels).mockResolvedValue({ all: [model], scoped: [] });
  const control = createRef<SessionHandoffControl>();
  const generation = { current: 0 };
  const switchSession = vi.fn().mockResolvedValue(true);
  const isDraftMounted = vi.fn(() => false);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const references = createSessionReferences();
  references.setConversation({
    type: "conversation-state",
    session: { ...session, name: "Original" },
  });
  const render = (current: ConversationState["session"]) =>
    root.render(
      <SessionReferencesProvider references={references}>
        <SessionHandoff
          session={current}
          controlRef={control}
          generation={generation}
          isDraftMounted={isDraftMounted}
          switchSession={switchSession}
        />
      </SessionReferencesProvider>,
    );
  await act(async () => render(session));
  dispose = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return {
    control,
    generation,
    switchSession,
    isDraftMounted,
    store: root.store,
    render,
    references,
  };
}
function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing ${name}`);
  return found;
}

it("retains a failed prompt and retries an edited version without another writer call", async () => {
  const { control, switchSession, store } = await setup();
  vi.mocked(generateHandoff).mockResolvedValue(result);
  vi.mocked(createHandoffDestination)
    .mockRejectedValueOnce(new Error("Cannot restore model"))
    .mockResolvedValueOnce(destination);
  await act(async () => {
    expect(control.current?.show("source", "--fresh --same Continue", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  expect(generateHandoff).toHaveBeenCalledWith({
    sessionId: "source",
    writer: { kind: "fresh", provider: "p", id: "m" },
    instructions: "Continue",
  });
  expect(switchSession).not.toHaveBeenCalled();
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff destination failed. Review or retry the retained prompt.",
    "error",
  );
  expect(announceForeground).not.toHaveBeenCalledWith(
    "Handoff destination failed. Review or retry the retained prompt.",
  );
  await act(async () => button("Review handoff prompt").click());
  expect(document.body.textContent).toContain("Cannot restore model");
  const composer = addComposer();
  const prompt = document.querySelector<HTMLTextAreaElement>("#handoff-prompt");
  if (!prompt) throw new Error("Missing retained prompt");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      prompt,
      "Edited prompt",
    );
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    button("Retry session creation").focus();
    button("Retry session creation").click();
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(composer));
  expect(createHandoffDestination).toHaveBeenLastCalledWith({
    sessionId: "source",
    continuation: result.sourceSelection,
  });
  expect(generateHandoff).toHaveBeenCalledTimes(1);
  expect(store.load(destination.sessionFile)?.draft).toBe("Edited prompt");
});

it("retries a failed local save without recreating the session or regenerating the prompt", async () => {
  const { control, store, switchSession } = await setup();
  vi.mocked(generateHandoff).mockResolvedValue(result);
  vi.mocked(createHandoffDestination).mockResolvedValue(destination);
  vi.spyOn(store, "saveNew").mockImplementationOnce(() => {
    throw new Error("Storage full");
  });
  await act(async () => {
    expect(control.current?.show("source", "--fresh --same", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  expect(switchSession).not.toHaveBeenCalled();
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff draft could not be saved. Review or retry the retained prompt.",
    "error",
  );
  await act(async () => button("Review handoff prompt").click());
  expect(document.querySelector<HTMLTextAreaElement>("#handoff-prompt")?.value).toBe(result.prompt);
  expect(unavailable(document.querySelector<HTMLSelectElement>("#handoff-retry-model"))).toBe(true);
  expect(unavailable(document.querySelector<HTMLSelectElement>("#handoff-retry-thinking"))).toBe(
    true,
  );
  await act(async () => button("Retry saving draft").click());
  expect(createHandoffDestination).toHaveBeenCalledTimes(1);
  expect(generateHandoff).toHaveBeenCalledTimes(1);
  expect(store.load(destination.sessionFile)?.draft).toBe(result.prompt);
  expect(switchSession).not.toHaveBeenCalled();
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff saved in a background session. The fresh transcript was truncated.",
    "info",
  );
});

it.each(["saved draft", "open editor"])(
  "retains the handoff prompt without overwriting an existing %s",
  async (reason) => {
    const { control, store, isDraftMounted, switchSession } = await setup();
    if (reason === "saved draft")
      store.save({
        cwd: destination.cwd,
        sessionFile: destination.sessionFile,
        persistence: "uncertain",
        draft: "Existing",
      });
    else isDraftMounted.mockReturnValue(true);
    vi.mocked(generateHandoff).mockResolvedValue(result);
    vi.mocked(createHandoffDestination).mockResolvedValue(destination);
    await act(async () => {
      expect(control.current?.show("source", "--fresh --same", () => true)).toBe(true);
    });
    await act(async () => button("Generate handoff").click());
    await act(async () => button("Review handoff prompt").click());
    expect(document.querySelector<HTMLTextAreaElement>("#handoff-prompt")?.value).toBe(
      result.prompt,
    );
    expect(switchSession).not.toHaveBeenCalled();
    if (reason === "saved draft")
      expect(store.load(destination.sessionFile)?.draft).toBe("Existing");
    const composer = addComposer();
    await act(async () => button("Discard prompt").click());
    await act(async () => {
      button("Discard").focus();
      button("Discard").click();
    });
    await vi.waitFor(() => expect(document.activeElement).toBe(composer));
  },
);

it("reports an opening error without treating an already saved handoff as a failed creation", async () => {
  const { control, store, switchSession } = await setup();
  let finish!: (value: HandoffResult) => void;
  vi.mocked(generateHandoff).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  vi.mocked(createHandoffDestination).mockResolvedValue(destination);
  switchSession.mockRejectedValue(new Error("Cannot open destination"));
  await act(async () => {
    expect(control.current?.show("source", "--fresh --same", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  await act(async () => finish(result));
  expect(store.load(destination.sessionFile)?.draft).toBe(result.prompt);
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff saved, but could not be opened: Cannot open destination",
    "error",
  );
  expect(document.body.textContent).not.toContain("Review handoff prompt");
  expect(createHandoffDestination).toHaveBeenCalledTimes(1);
});

it("shows a handoff generation failure without a duplicate announcement", async () => {
  const { control } = await setup();
  vi.mocked(generateHandoff).mockRejectedValue(
    new HttpError("Writer failed", 409, "handoff-failed"),
  );
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  expect(toastForeground).toHaveBeenCalledWith("Writer failed", "error");
  expect(announceForeground).not.toHaveBeenCalledWith("Writer failed");
});

it("uses the current session name for background handoff status and failure", async () => {
  const { control, generation, render, references } = await setup();
  let reject!: (error: Error) => void;
  vi.mocked(generateHandoff).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  generation.current++;
  references.setConversation({
    type: "conversation-state",
    session: { ...session, sessionId: "other" },
    background: [{ ...session, name: "Renamed", waiting: false }],
  });
  await act(async () => render({ ...session, sessionId: "other" }));
  expect(document.body.textContent).toContain("Handoff from session Renamed:");
  await act(async () => reject(new HttpError("Writer failed", 409, "handoff-failed")));
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff in session Renamed: Writer failed",
    "error",
  );
});

it("does not attribute a background handoff to a replacement backend", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  const { control, generation, render, references } = await setup();
  let reject!: (error: Error) => void;
  vi.mocked(generateHandoff).mockReturnValue(new Promise((_, fail) => (reject = fail)));
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  setRemoteController("second");
  references.setConversation({
    type: "conversation-state",
    session: { ...session, name: "Replacement" },
  });
  generation.current++;
  await act(async () => render({ ...session, sessionId: "other" }));
  expect(document.body.textContent).toContain("Handoff from session Unavailable session:");
  await act(async () => reject(new HttpError("Writer failed", 409, "handoff-failed")));
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff in session Unavailable session: Writer failed",
    "error",
  );
});

it("reports an interrupted handoff as uncertain without retrying it", async () => {
  const { control } = await setup();
  vi.mocked(generateHandoff).mockRejectedValue(new TypeError("Connection lost"));
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  expect(toastForeground).toHaveBeenCalledWith(
    "Connection lost Handoff outcome is uncertain; generation may have continued without returning its prompt. Check the conversation before trying again.",
    "error",
  );
  expect(generateHandoff).toHaveBeenCalledTimes(1);
  expect(createHandoffDestination).not.toHaveBeenCalled();
});

it("shows a model-load failure in a Toast and keeps its detail readable", async () => {
  const { control } = await setup();
  vi.mocked(loadModels).mockRejectedValueOnce(new Error("Models unavailable"));
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  expect(toastForeground).toHaveBeenCalledWith("Models unavailable", "error");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Models unavailable");
  expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
  await act(async () => {
    button("Retry loading models").focus();
    button("Retry loading models").click();
  });
  expect(loadModels).toHaveBeenCalledTimes(2);
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain(
    "Models unavailable",
  );
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Hand off conversation"));
  expect(announceForeground).toHaveBeenLastCalledWith("Handoff models loaded.");
  expect(generateHandoff).not.toHaveBeenCalled();
});

it("closes and explains a setup whose draft changed before generation", async () => {
  const { control } = await setup();
  let canPresent = true;
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => canPresent)).toBe(true);
  });
  canPresent = false;
  await act(async () => button("Generate handoff").click());
  expect(generateHandoff).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff setup closed because the conversation or draft changed.",
    "info",
  );
});

it("explains when a source change closes an open setup", async () => {
  const { control, generation, render } = await setup();
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  generation.current++;
  await act(async () => render({ ...session, sessionId: "other", sessionFile: "C:\\other.jsonl" }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(generateHandoff).not.toHaveBeenCalled();
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff setup closed because the conversation or draft changed.",
    "info",
  );
});

it("reports a model-load failure even when the draft became stale", async () => {
  const { control } = await setup();
  let canPresent = true;
  let fail!: (error: Error) => void;
  vi.mocked(loadModels).mockReturnValue(new Promise((_, reject) => (fail = reject)));
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => canPresent)).toBe(true);
  });
  canPresent = false;
  await act(async () => fail(new Error("Models unavailable")));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff setup closed because the conversation or draft changed. Cannot load handoff models: Models unavailable",
    "error",
  );
});

it("announces handoff loading and saving without live status regions", async () => {
  const { control } = await setup();
  let load!: (models: Awaited<ReturnType<typeof loadModels>>) => void;
  let generate!: (value: HandoffResult) => void;
  let save!: (value: typeof destination) => void;
  vi.mocked(loadModels).mockReturnValue(new Promise((resolve) => (load = resolve)));
  vi.mocked(generateHandoff).mockReturnValue(new Promise((resolve) => (generate = resolve)));
  vi.mocked(createHandoffDestination).mockReturnValue(new Promise((resolve) => (save = resolve)));
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Loading models");
  expect(document.querySelector('[role="status"]')).toBeNull();
  expect(announceForeground).toHaveBeenCalledWith("Loading handoff models.");
  await act(async () => load({ all: [model], scoped: [] }));
  await act(async () => button("Generate handoff").click());
  expect(document.body.textContent).toContain("Handoff generation in progress.");
  expect(document.querySelector('[role="status"]')).toBeNull();
  await act(async () => generate(result));
  expect(document.body.textContent).toContain("Preparing handoff session.");
  expect(announceForeground).toHaveBeenCalledWith("Preparing handoff session.");
  await act(async () => save(destination));
});

it("keeps a late destination in the background after another session is selected", async () => {
  const { control, generation, switchSession, store, render } = await setup();
  let finish!: (value: HandoffResult) => void;
  vi.mocked(generateHandoff).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  vi.mocked(createHandoffDestination).mockResolvedValue(destination);
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  generation.current++;
  await act(async () => render({ ...session, sessionId: "other", sessionFile: "C:\\other.jsonl" }));
  await act(async () => {
    finish(result);
    await Promise.resolve();
  });
  expect(switchSession).not.toHaveBeenCalled();
  expect(store.load(destination.sessionFile)?.draft).toBe(result.prompt);
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff saved in a background session. The fresh transcript was truncated.",
    "info",
  );
});

it.each(["open", "draft"] as const)(
  "reports a %s failure through the real handoff and conversation switch",
  async (failure) => {
    vi.mocked(loadConversationSelection).mockResolvedValue({
      cwd: session.cwd,
      sessionFile: session.sessionFile!,
      persistence: "persisted",
      draft: "",
    });
    vi.mocked(loadSessionVisits).mockResolvedValue([]);
    vi.mocked(loadModels).mockResolvedValue({ all: [model], scoped: [] });
    vi.mocked(loadSessionCommands).mockResolvedValue({
      sessionId: session.sessionId,
      commands: [],
    });
    vi.mocked(openConversation).mockRejectedValue(new Error("Cannot open destination"));
    let finish!: (value: HandoffResult) => void;
    vi.mocked(generateHandoff).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    vi.mocked(createHandoffDestination).mockResolvedValue(destination);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    dispose = async () => {
      await act(async () => root.unmount());
      container.remove();
    };
    await act(async () => root.render(<ConversationView session={session} connected />));
    const editor = container.querySelector<HTMLTextAreaElement>("#conversation-draft");
    if (!editor) throw new Error("Missing composer");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        editor,
        "/hand-off --live --same",
      );
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    if (failure === "draft")
      vi.spyOn(root.storage, "setItem").mockImplementation(() => {
        throw new Error("Cannot save draft");
      });
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => button("Generate handoff").click());
    await act(async () => finish(result));
    if (failure === "open")
      expect(openConversation).toHaveBeenCalledWith({
        cwd: destination.cwd,
        sessionFile: destination.sessionFile,
      });
    else expect(openConversation).not.toHaveBeenCalled();
    if (failure === "draft") {
      expect(toastForeground).toHaveBeenCalledWith(
        "Handoff draft could not be saved. Review or retry the retained prompt.",
        "error",
      );
      expect(toastForeground).toHaveBeenCalledWith("Draft not saved: Cannot save draft", "error");
      expect(toastForeground).toHaveBeenCalledTimes(2);
    } else {
      expect(toastForeground).toHaveBeenCalledWith(
        "Handoff saved in a background session, but could not be opened. The fresh transcript was truncated.",
        "error",
      );
      expect(toastForeground).toHaveBeenCalledTimes(1);
    }
    expect(container.textContent).toContain(
      failure === "draft" ? "Cannot save draft" : "Cannot open destination",
    );
  },
);

it("cancels the source operation even after switching sessions", async () => {
  const { control, generation, render } = await setup();
  const composer = addComposer();
  let fail!: (error: Error) => void;
  vi.mocked(generateHandoff).mockReturnValue(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  vi.mocked(cancelHandoff).mockResolvedValue(undefined);
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => true)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  generation.current++;
  await act(async () => render({ ...session, sessionId: "other", sessionFile: "C:\\other.jsonl" }));
  await act(async () => {
    button("Cancel handoff").focus();
    button("Cancel handoff").click();
  });
  expect(cancelHandoff).toHaveBeenCalledWith("source");
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff cancellation requested. Session: Original",
    "info",
  );
  await act(async () => fail(new Error("Handoff generation canceled.")));
  expect(document.activeElement).toBe(composer);
  expect(createHandoffDestination).not.toHaveBeenCalled();
});

it("uses independent writer and continuation models and thinking", async () => {
  const { control } = await setup();
  const next = { provider: "q", id: "n", name: "Next" };
  vi.mocked(loadModels).mockResolvedValue({ all: [model, next], scoped: [] });
  vi.mocked(generateHandoff).mockResolvedValue(result);
  vi.mocked(createHandoffDestination).mockResolvedValue(destination);
  await act(async () => {
    expect(control.current?.show("source", "--fresh Continue", () => true)).toBe(true);
  });
  const nextModel = document.querySelector<HTMLSelectElement>("#handoff-next-model");
  const thinking = document.querySelector<HTMLSelectElement>("#handoff-thinking");
  if (!nextModel || !thinking) throw new Error("Missing continuation controls");
  await act(async () => {
    nextModel.value = "1";
    nextModel.dispatchEvent(new Event("change", { bubbles: true }));
    thinking.value = "low";
    thinking.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("Generate handoff").click());
  expect(generateHandoff).toHaveBeenCalledWith({
    sessionId: "source",
    writer: { kind: "fresh", provider: "p", id: "m" },
    instructions: "Continue",
  });
  expect(createHandoffDestination).toHaveBeenCalledWith({
    sessionId: "source",
    continuation: { provider: "q", id: "n", thinkingLevel: "low" },
  });
});

it("keeps a completed handoff in the background if the source draft changes", async () => {
  const { control, switchSession } = await setup();
  let canPresent = true;
  let finish!: (value: HandoffResult) => void;
  vi.mocked(generateHandoff).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  vi.mocked(createHandoffDestination).mockResolvedValue(destination);
  await act(async () => {
    expect(control.current?.show("source", "--live --same", () => canPresent)).toBe(true);
  });
  await act(async () => button("Generate handoff").click());
  canPresent = false;
  await act(async () => {
    finish(result);
    await Promise.resolve();
  });
  expect(switchSession).not.toHaveBeenCalled();
  expect(toastForeground).toHaveBeenCalledWith(
    "Handoff saved in a background session. The fresh transcript was truncated.",
    "info",
  );
});
