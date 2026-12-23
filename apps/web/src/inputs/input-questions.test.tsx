// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState, InputRequest, QuestionFormRequest } from "contracts";
import { InputRequests } from "./input-requests";
import { submitQuestionForm } from "../conversation/question-form";
import { announceForeground } from "../feedback/foreground-announcement";
import { toastForeground } from "../feedback/foreground-toast";
import { Toaster } from "../components/ui/toast";
import { toast } from "../components/ui/toast-manager";

vi.mock("../conversation/question-form", () => ({ submitQuestionForm: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const question: QuestionFormRequest = {
  id: "one",
  sessionId: "first",
  method: "question-form",
  toolCallId: "tool",
  form: {
    message: "First question",
    requestedSchema: {
      fieldOrder: ["reason"],
      properties: { reason: { type: "string", title: "Why?" } },
    },
  },
};

function session(
  sessionId: string,
  requests: (InputRequest | QuestionFormRequest)[] = [],
): ConversationState["session"] {
  return {
    sessionId,
    cwd: "C:\\project",
    status: "ready",
    idle: !requests.length,
    inputs: requests.filter(
      (request): request is InputRequest => request.method !== "question-form",
    ),
    questions: requests.filter(
      (request): request is QuestionFormRequest => request.method === "question-form",
    ),
    diagnostics: [],
    entries: [],
  };
}

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

it("moves focus to the message box when a focused Answer question button goes away", async () => {
  const draft = document.body.appendChild(document.createElement("textarea"));
  draft.id = "conversation-draft";
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [question])} connected />),
    );
    button("Answer question").focus();
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    expect(document.activeElement).toBe(draft);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    draft.remove();
    vi.resetAllMocks();
  }
});

it("retains a failed question answer without guessing its removal outcome", async () => {
  let reject!: (error: Error) => void;
  vi.mocked(submitQuestionForm).mockReturnValue(
    new Promise<"accepted">((_, fail) => {
      reject = fail;
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const transcript = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    const render = (inputs: (InputRequest | QuestionFormRequest)[]) =>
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
    expect(transcript.textContent).toContain("The submission outcome may be unknown.");
    expect(toastForeground).not.toHaveBeenCalledWith(
      "An input request is no longer pending; it was answered, expired, or canceled.",
      "info",
    );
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
      inputs: [],
      questions: [question],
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
  const second = { ...question, id: "two", form: { ...question.form, message: "Second question" } };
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
    await act(async () => button("Second question").click());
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

it("does not restore inline-question focus after the user moves elsewhere", async () => {
  const callbacks: VoidFunction[] = [];
  const scheduled = vi.spyOn(globalThis, "queueMicrotask").mockImplementation((callback) => {
    callbacks.push(callback);
  });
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
    transcript.querySelector<HTMLTextAreaElement>("textarea")?.focus();
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    expect(callbacks).not.toHaveLength(0);
    other.focus();
    for (const callback of callbacks) callback();
    expect(document.activeElement).toBe(other);
  } finally {
    scheduled.mockRestore();
    await act(async () => root.unmount());
    container.remove();
    transcript.remove();
    composer.remove();
    other.remove();
  }
});

it.each(["modal", "inline"] as const)(
  "returns from the pending-question list without losing a %s answer",
  async (presentation) => {
    const container = document.createElement("div");
    const transcript = document.createElement("div");
    document.body.append(container, transcript);
    const root = createRoot(container);
    const second = {
      ...question,
      id: "two",
      form: { ...question.form, message: "Second question" },
    };
    const escape = async (target: HTMLElement, options: KeyboardEventInit = {}) => {
      await act(async () =>
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            bubbles: true,
            cancelable: true,
            ...options,
          }),
        ),
      );
    };
    try {
      await act(async () =>
        root.render(
          <InputRequests
            session={session("first", [question, second])}
            connected
            questionPresentation={presentation}
            inlineQuestionsTarget={transcript}
          />,
        ),
      );
      const answer = button("Answer questions");
      answer.focus();
      await act(async () => answer.click());
      const heading = document.getElementById("pending-questions-heading");
      if (!heading) throw new Error("Missing pending questions");
      await escape(heading, { ctrlKey: true });
      expect(document.getElementById("pending-questions-heading")).toBeTruthy();
      await escape(heading);
      expect(document.getElementById("pending-questions-heading")).toBeNull();
      expect(document.activeElement).toBe(answer);

      await act(async () => answer.click());
      await act(async () => button("Second question").click());
      if (presentation === "inline") {
        const secondForm = transcript.querySelector<HTMLElement>('[data-inline-question-id="two"]');
        const field = secondForm?.querySelector<HTMLTextAreaElement>("textarea");
        if (!field) throw new Error("Missing inline question field");
        await act(async () => {
          Reflect.set(HTMLTextAreaElement.prototype, "value", "Draft", field);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await act(async () => answer.click());
        await act(async () => button("First question").click());
        expect(document.activeElement?.textContent).toBe("First question");
        await act(async () => answer.click());
        await act(async () => button("Second question").click());
        expect(secondForm?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Draft");
        return;
      }
      const field = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
      if (!field) throw new Error("Missing question field");
      await act(async () => {
        Reflect.set(HTMLTextAreaElement.prototype, "value", "Draft", field);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await escape(field);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Second question"));
      await escape(button("Second question"));
      expect(document.activeElement).toBe(answer);
      await act(async () => answer.click());
      await act(async () => button("Second question").click());
      expect(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')?.value).toBe(
        "Draft",
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
      transcript.remove();
    }
  },
);

it("closes the pending list and restores focus when requests expire", async () => {
  const container = document.createElement("div");
  const elsewhere = document.createElement("button");
  document.body.append(container, elsewhere);
  const root = createRoot(container);
  const second = { ...question, id: "two", form: { ...question.form, message: "Second question" } };
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [question, second])} connected />),
    );
    button("Answer questions").focus();
    await act(async () => button("Answer questions").click());
    expect(document.activeElement?.textContent).toBe("Pending questions");
    await act(async () =>
      root.render(<InputRequests session={session("first", [question])} connected />),
    );
    expect(document.getElementById("pending-questions-heading")).toBeNull();
    expect(document.activeElement).toBe(button("Answer question"));
    await act(async () =>
      root.render(<InputRequests session={session("first", [question, second])} connected />),
    );
    expect(document.getElementById("pending-questions-heading")).toBeNull();
    await act(async () => button("Answer questions").click());
    elsewhere.focus();
    await act(async () =>
      root.render(<InputRequests session={session("first", [question])} connected />),
    );
    expect(document.activeElement).toBe(elsewhere);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    elsewhere.remove();
  }
});

it("keeps a later extension request out of an open question dialog", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const extension: InputRequest = {
    id: "extension",
    sessionId: "first",
    method: "input",
    title: "Extension input",
  };
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [question])} connected />),
    );
    await act(async () => button("Answer question").click());
    await act(async () =>
      root.render(<InputRequests session={session("first", [question, extension])} connected />),
    );
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("First question");
    await act(async () => button("Handle later").click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => button("Answer pending input").click());
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Extension input");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("defers on Escape and returns focus after submitting", async () => {
  const container = document.createElement("div");
  const previous = document.createElement("button");
  const composer = document.createElement("textarea");
  composer.id = "conversation-draft";
  document.body.append(container, previous, composer);
  const root = createRoot(container);
  vi.mocked(submitQuestionForm).mockResolvedValue("accepted");
  try {
    previous.focus();
    await act(async () =>
      root.render(<InputRequests session={session("first", [question])} connected />),
    );
    await act(async () =>
      previous.dispatchEvent(
        new KeyboardEvent("keydown", { key: "/", code: "Slash", altKey: true, bubbles: true }),
      ),
    );
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("First question"));
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(previous));
    expect(submitQuestionForm).not.toHaveBeenCalled();

    await act(async () => {
      button("Answer question").focus();
      button("Answer question").click();
    });
    const textarea = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!textarea || !descriptor?.set) throw new Error("Missing answer field");
    await act(async () => {
      descriptor.set?.call(textarea, "Answer");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Submit answers").click());
    expect(submitQuestionForm).toHaveBeenCalledWith({
      sessionId: "first",
      id: "one",
      submissionId: expect.any(String),
      response: {
        outcome: "answered",
        answers: { reason: { kind: "value", value: "Answer" } },
      },
    });
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    await vi.waitFor(() => expect(document.activeElement).toBe(composer));
    await act(async () =>
      previous.dispatchEvent(
        new KeyboardEvent("keydown", { key: "/", code: "Slash", altKey: true, bubbles: true }),
      ),
    );
    expect(announceForeground).toHaveBeenCalledWith("No questions are pending in this session.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    previous.remove();
    composer.remove();
    vi.resetAllMocks();
  }
});
