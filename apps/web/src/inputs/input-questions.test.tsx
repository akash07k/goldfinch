// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState, InputRequest } from "contracts";
import { InputRequests } from "./input-requests";
import { respondToInput } from "../conversation/conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { Toaster } from "../components/ui/toast";
import { toast } from "../components/ui/toast-manager";

vi.mock("../conversation/conversation", () => ({ respondToInput: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const question: Extract<InputRequest, { method: "question" }> = {
  id: "one",
  sessionId: "first",
  method: "question",
  title: "First question",
  questions: [{ kind: "text", question: "Why?" }],
};

function session(sessionId: string, inputs: InputRequest[] = []): ConversationState["session"] {
  return {
    sessionId,
    cwd: "C:\\project",
    status: "ready",
    idle: !inputs.length,
    inputs,
    diagnostics: [],
    entries: [],
  };
}

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

it("retains a failed question answer and its removal notice until focus returns", async () => {
  let reject!: (error: Error) => void;
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  vi.mocked(respondToInput).mockReturnValue(
    new Promise<void>((_, fail) => {
      reject = fail;
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const transcript = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    const render = (inputs: InputRequest[]) =>
      root.render(
        <InputRequests
          session={session("first", inputs)}
          connected
          questionPresentation="inline"
          inlineQuestionsTarget={transcript}
        />,
      );
    await act(async () => render([question]));
    const field = transcript.querySelector<HTMLTextAreaElement>("textarea");
    if (!field) throw new Error("Missing inline answer");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "answer", field);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Submit answers").click());
    await act(async () => render([]));
    await act(async () => reject(new Error("Cannot submit question")));
    vi.mocked(toastForeground).mockClear();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledWith(
      "An input request is no longer pending; it was answered, expired, or canceled.",
      "info",
    );
    expect(toastForeground).toHaveBeenCalledWith("Cannot submit question", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    transcript.remove();
    vi.resetAllMocks();
  }
});

it("opens a question while a notification is focused", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toaster>
          <InputRequests session={session("first", [question])} connected />
        </Toaster>,
      ),
    );
    await act(async () =>
      toast.add({ title: "Test notification", type: "error", priority: "high" }),
    );
    await act(async () =>
      button("Answer question").dispatchEvent(
        new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true }),
      ),
    );
    const viewport = document.querySelector<HTMLElement>('[data-slot="toast-viewport"]');
    expect(document.activeElement).toBe(viewport);
    expect(viewport?.querySelector('[role="alertdialog"]')).toBeTruthy();
    await act(async () => button("Answer question").click());
    expect(document.querySelector('[data-slot="dialog-content"]')?.textContent).toContain(
      "First question",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("ignores hidden overlays but still blocks another open dialog", async () => {
  const container = document.createElement("div");
  const overlay = document.createElement("div");
  overlay.setAttribute("role", "dialog");
  overlay.hidden = true;
  document.body.append(container, overlay);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [question])} connected />),
    );
    await act(async () => button("Answer question").click());
    expect(document.querySelector('[data-slot="dialog-content"]')?.textContent).toContain(
      "First question",
    );
    await act(async () => button("Handle later").click());
    overlay.hidden = false;
    await act(async () => button("Answer question").click());
    expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull();
    expect(announceForeground).toHaveBeenCalledWith(
      "Handle the open dialog before opening another request.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    overlay.remove();
    vi.resetAllMocks();
  }
});

it("defers a modal without losing its session-owned draft", async () => {
  const container = document.createElement("div");
  const previous = document.createElement("button");
  document.body.append(container, previous);
  const root = createRoot(container);
  const background: ConversationState["background"] = [
    {
      sessionId: "first",
      cwd: "C:\\project",
      status: "ready",
      idle: false,
      waiting: true,
      inputs: [question],
      diagnostics: [],
    },
  ];
  try {
    previous.focus();
    await act(async () =>
      root.render(<InputRequests session={session("first", [question])} connected />),
    );
    expect(document.activeElement).toBe(previous);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () =>
      previous.dispatchEvent(
        new KeyboardEvent("keydown", { key: "/", code: "Slash", altKey: true, bubbles: true }),
      ),
    );
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("First question"));
    const textarea = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!textarea || !descriptor?.set) throw new Error("Missing answer field");
    await act(async () => {
      descriptor.set?.call(textarea, "Partial");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Handle later").click());
    await vi.waitFor(() => expect(document.activeElement).toBe(previous));
    await act(async () =>
      root.render(<InputRequests session={session("second")} background={background} connected />),
    );
    await act(async () =>
      root.render(<InputRequests session={session("first", [question])} connected />),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => button("Answer question").click());
    expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Partial");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    previous.remove();
  }
});

it("lists multiple inline requests and focuses the selected panel in the transcript", async () => {
  const container = document.createElement("div");
  const transcript = document.createElement("div");
  document.body.append(container, transcript);
  const root = createRoot(container);
  const second = { ...question, id: "two", title: "Second question" };
  try {
    await act(async () =>
      root.render(
        <InputRequests
          session={session("first", [question, second])}
          connected
          questionPresentation="inline"
          inlineQuestionsTarget={transcript}
        />,
      ),
    );
    expect(transcript.querySelectorAll("textarea")).toHaveLength(2);
    await act(async () => button("Answer questions").click());
    expect(document.activeElement?.textContent).toBe("Pending questions");
    await act(async () => button("Second question: Why?").click());
    expect(document.activeElement?.textContent).toBe("Second question");
    expect(transcript.contains(document.activeElement)).toBe(true);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    transcript.remove();
  }
});

it.each([true, false])(
  "restores focus on inline question removal only when focus was inside: %s",
  async (inside) => {
    const container = document.body.appendChild(document.createElement("div"));
    const transcript = document.body.appendChild(document.createElement("div"));
    const composer = document.body.appendChild(document.createElement("textarea"));
    composer.id = "conversation-draft";
    const other = document.body.appendChild(document.createElement("button"));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <InputRequests
            session={session("first", [question])}
            connected
            questionPresentation="inline"
            inlineQuestionsTarget={transcript}
          />,
        ),
      );
      const field = transcript.querySelector<HTMLTextAreaElement>("textarea");
      if (!field) throw new Error("Missing inline answer");
      (inside ? field : other).focus();
      await act(async () =>
        root.render(
          <InputRequests
            session={session("first")}
            connected
            questionPresentation="inline"
            inlineQuestionsTarget={transcript}
          />,
        ),
      );
      expect(document.activeElement).toBe(inside ? composer : other);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      transcript.remove();
      composer.remove();
      other.remove();
    }
  },
);

