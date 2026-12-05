// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createDraftRoot as createRoot } from "../../../test-support/draft-root";
import { afterEach, expect, it, vi } from "vite-plus/test";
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
});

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
  const prompt = document.querySelector<HTMLTextAreaElement>("#handoff-prompt");
  if (!prompt) throw new Error("Missing retained prompt");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      prompt,
      "Edited prompt",
    );
    prompt.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Retry session creation").click());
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
  expect(document.querySelector<HTMLSelectElement>("#handoff-retry-model")?.disabled).toBe(true);
  expect(document.querySelector<HTMLSelectElement>("#handoff-retry-thinking")?.disabled).toBe(true);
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

