// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { InputRequest, QuestionPresentation } from "contracts";
import { respondToInput } from "../conversation/conversation";
import { QuestionRequest } from "./question-request";

vi.mock("../conversation/conversation", () => ({ respondToInput: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps the answer across deferred modal and inline presentation", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "owner",
    method: "question",
    title: "Question",
    questions: [{ kind: "text", question: "Why?" }],
  };
  const container = document.createElement("div");
  const transcript = document.createElement("div");
  const previous = document.createElement("button");
  document.body.append(container, transcript, previous);
  const root = createRoot(container);
  const returnFocus = createRef<HTMLElement>();
  returnFocus.current = previous;
  const onClose = vi.fn();
  const started = vi.fn();
  vi.mocked(respondToInput).mockResolvedValue();
  const render = (presentation: QuestionPresentation, open: boolean, foreground = true) => (
    <QuestionRequest
      request={request}
      foreground={foreground}
      connected
      presentation={presentation}
      inlineTarget={transcript}
      open={open}
      returnFocus={returnFocus}
      onHeading={() => {}}
      onClose={onClose}
      onAnswerStart={started}
      onAnswerFailure={vi.fn()}
    />
  );
  try {
    previous.focus();
    await act(async () => root.render(render("modal", true)));
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Question"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Question 1 of 1: Why?",
    );
    const textarea = document.querySelector<HTMLTextAreaElement>("textarea");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!textarea || !descriptor?.set) throw new Error("Missing answer field");
    await act(async () => {
      descriptor.set?.call(textarea, "Partial answer");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const later = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Handle later",
    );
    if (!later) throw new Error("Missing defer action");
    await act(async () => later.click());
    expect(onClose).toHaveBeenCalledOnce();
    await act(async () => root.render(render("modal", false)));
    await act(async () => root.render(render("inline", false, false)));
    await act(async () => root.render(render("inline", false)));
    expect(transcript.querySelector("textarea")?.value).toBe("Partial answer");
    expect(transcript.textContent).toContain("Question 1 of 1: Why?");
    const submit = [...transcript.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit answers",
    );
    if (!submit) throw new Error("Missing submit action");
    await act(async () => submit.click());
    expect(started).toHaveBeenCalledOnce();
    expect(respondToInput).toHaveBeenCalledWith({
      sessionId: "owner",
      id: "request",
      value: {
        answers: [{ selected: [], custom: "Partial answer", comment: "", skipped: false }],
      },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    transcript.remove();
    previous.remove();
    vi.resetAllMocks();
  }
});

it.each(["modal", "inline"] as const)(
  "keeps the named question region and positions through batch review in %s mode",
  async (presentation) => {
    const request: Extract<InputRequest, { method: "question" }> = {
      id: "batch",
      sessionId: "owner",
      method: "question",
      title: "Questions",
      questions: [
        { kind: "text", question: "First?" },
        { kind: "text", question: "Second?" },
      ],
    };
    const container = document.createElement("div");
    const transcript = document.createElement("div");
    document.body.append(container, transcript);
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <QuestionRequest
            request={request}
            foreground
            connected
            presentation={presentation}
            inlineTarget={transcript}
            open
            returnFocus={createRef<HTMLElement>()}
            onHeading={() => {}}
            onClose={() => {}}
            onAnswerStart={() => {}}
            onAnswerFailure={() => {}}
          />,
        ),
      );
      const surface =
        presentation === "inline" ? transcript : document.querySelector('[role="dialog"]');
      if (!surface) throw new Error("Missing question surface");
      const region = surface.querySelector("section[aria-labelledby]");
      expect(region?.getAttribute("aria-labelledby")).toBe(region?.querySelector("h2")?.id);
      expect(region?.querySelectorAll("section[aria-labelledby]")).toHaveLength(0);
      const expected = ["Question 1 of 2: First?", "Question 2 of 2: Second?"];
      expect([...region!.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual(
        expected,
      );
      const review = [...surface.querySelectorAll("button")].find(
        (item) => item.textContent === "Review answers",
      );
      if (!review) throw new Error("Missing review action");
      const focused = vi.fn();
      surface.addEventListener("focusin", focused);
      review.focus();
      focused.mockClear();
      await act(async () => review.click());
      const submit = [...surface.querySelectorAll("button")].find(
        (item) => item.textContent === "Submit answers",
      );
      expect(submit).not.toBe(review);
      expect(document.activeElement?.textContent).toBe("Review your answers before submitting.");
      expect(focused).toHaveBeenCalledOnce();
      expect([...region!.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual(
        expected,
      );
      expect(region?.textContent).toContain("Review your answers");
      expect(region?.textContent).toContain("Edit answers");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      transcript.remove();
    }
  },
);

it.each(["modal", "inline"] as const)(
  "backs through confirmation and review without losing the draft in %s mode",
  async (presentation) => {
    const request: Extract<InputRequest, { method: "question" }> = {
      id: "batch",
      sessionId: "owner",
      method: "question",
      title: "Questions",
      questions: [
        { kind: "text", question: "First?" },
        { kind: "text", question: "Second?" },
      ],
    };
    const container = document.createElement("div");
    const transcript = document.createElement("div");
    document.body.append(container, transcript);
    const root = createRoot(container);
    const onClose = vi.fn();
    const button = (text: string) => {
      const found = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === text,
      );
      if (!found) throw new Error(`Missing ${text}`);
      return found;
    };
    const escape = async (target: Element, options: KeyboardEventInit = {}) => {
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
          <QuestionRequest
            request={request}
            foreground
            connected
            presentation={presentation}
            inlineTarget={transcript}
            open
            returnFocus={createRef<HTMLElement>()}
            onHeading={() => {}}
            onClose={onClose}
            onAnswerStart={() => {}}
            onAnswerFailure={() => {}}
          />,
        ),
      );
      const field = document.querySelector<HTMLTextAreaElement>("textarea");
      const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
      if (!field || !descriptor?.set) throw new Error("Missing answer field");
      await act(async () => {
        descriptor.set?.call(field, "Partial answer");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      button("Review answers").focus();
      await act(async () => button("Review answers").click());
      button("Submit answers").focus();
      await act(async () => button("Submit answers").click());
      expect(document.body.textContent).toContain("Submit with unanswered questions skipped?");

      const back = button("Go back");
      const description = back.getAttribute("aria-describedby");
      expect(description && document.getElementById(description)?.textContent).toBe(
        "Submit with unanswered questions skipped?",
      );
      expect(document.activeElement).toBe(back);
      back.focus();
      for (const options of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
        await escape(back, options);
        expect(document.body.textContent).toContain("Submit with unanswered questions skipped?");
        expect(onClose).not.toHaveBeenCalled();
      }
      const handleInChild = (event: Event) => event.preventDefault();
      back.addEventListener("keydown", handleInChild, { once: true });
      await escape(back);
      expect(document.body.textContent).toContain("Submit with unanswered questions skipped?");
      expect(onClose).not.toHaveBeenCalled();

      await escape(back);
      expect(document.body.textContent).not.toContain("Submit with unanswered questions skipped?");
      expect(document.body.textContent).toContain("Review your answers");
      expect(document.activeElement).toBe(button("Submit answers"));
      await escape(button("Submit answers"));
      expect(document.body.textContent).not.toContain("Review your answers");
      expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Partial answer");
      expect(document.activeElement).toBe(button("Review answers"));

      button("Cancel question").focus();
      await act(async () =>
        button("Cancel question").dispatchEvent(
          new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
        ),
      );
      const cancelDescription = button("Go back").getAttribute("aria-describedby");
      expect(cancelDescription && document.getElementById(cancelDescription)?.textContent).toBe(
        "Cancel this question?",
      );
      await act(async () =>
        button("Go back").dispatchEvent(
          new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
        ),
      );
      expect(document.activeElement).toBe(button("Cancel question"));
      await act(async () => button("Cancel question").click());
      const moved =
        presentation === "modal" ? button("Handle later") : document.querySelector("h2");
      if (!moved) throw new Error("Missing focus target");
      moved.focus();
      await escape(moved);
      expect(document.activeElement).toBe(moved);
      expect(document.body.textContent).not.toContain("Cancel this question?");
      await escape(button("Cancel question"));
      expect(onClose).toHaveBeenCalledTimes(presentation === "modal" ? 1 : 0);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      transcript.remove();
      vi.resetAllMocks();
    }
  },
);

it.each(["modal", "inline"] as const)(
  "confirms skips and preserves direct batch answers during a failed submission in %s mode",
  async (presentation) => {
    const request: Extract<InputRequest, { method: "question" }> = {
      id: "batch",
      sessionId: "owner",
      method: "question",
      title: "Questions",
      questions: [
        { kind: "text", question: "First?" },
        { kind: "text", question: "Second?" },
      ],
    };
    let fail!: (reason: Error) => void;
    vi.mocked(respondToInput).mockReturnValue(
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
    );
    const container = document.createElement("div");
    const transcript = document.createElement("div");
    document.body.append(container, transcript);
    const root = createRoot(container);
    const onAnswerFailure = vi.fn();
    const button = (text: string) => {
      const found = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === text,
      );
      if (!found) throw new Error(`Missing ${text}`);
      return found;
    };
    try {
      await act(async () =>
        root.render(
          <QuestionRequest
            request={request}
            foreground
            connected
            presentation={presentation}
            inlineTarget={transcript}
            open
            returnFocus={createRef<HTMLElement>()}
            onHeading={() => {}}
            onClose={() => {}}
            onAnswerStart={() => {}}
            onAnswerFailure={onAnswerFailure}
          />,
        ),
      );
      const field = document.querySelector<HTMLTextAreaElement>("textarea");
      if (!field) throw new Error("Missing answer field");
      await act(async () => {
        Reflect.set(HTMLTextAreaElement.prototype, "value", "First answer", field);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => button("Submit answers").click());
      expect(vi.mocked(respondToInput)).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("Submit with unanswered questions skipped?");
      await act(async () => button("Submit with skips").click());
      expect(field.disabled).toBe(true);
      expect(vi.mocked(respondToInput)).toHaveBeenCalledExactlyOnceWith({
        sessionId: "owner",
        id: "batch",
        value: {
          answers: [
            { selected: [], custom: "First answer", comment: "", skipped: false },
            { selected: [], custom: "", comment: "", skipped: true },
          ],
        },
      });
      await act(async () => fail(new Error("Cannot submit")));
      expect(onAnswerFailure).toHaveBeenCalledExactlyOnceWith("Cannot submit");
      expect(document.body.textContent).toContain("Cannot submit");
      expect(document.querySelector('[role="alert"]')).toBeNull();
      expect(field.disabled).toBe(false);
      expect(field.value).toBe("First answer");
      expect(button("Submit with skips").disabled).toBe(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      transcript.remove();
      vi.resetAllMocks();
    }
  },
);

it.each(["modal", "inline"] as const)(
  "keeps submitted batch answers unchanged while the response is pending in %s mode",
  async (presentation) => {
    const request: Extract<InputRequest, { method: "question" }> = {
      id: "batch",
      sessionId: "owner",
      method: "question",
      title: "Questions",
      questions: [
        { kind: "text", question: "First?" },
        { kind: "text", question: "Second?" },
      ],
    };
    let fail!: (reason: Error) => void;
    vi.mocked(respondToInput).mockReturnValue(
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
    );
    const container = document.createElement("div");
    const transcript = document.createElement("div");
    document.body.append(container, transcript);
    const root = createRoot(container);
    const button = (text: string) => {
      const found = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === text,
      );
      if (!found) throw new Error(`Missing ${text}`);
      return found;
    };
    try {
      await act(async () =>
        root.render(
          <QuestionRequest
            request={request}
            foreground
            connected
            presentation={presentation}
            inlineTarget={transcript}
            open
            returnFocus={createRef<HTMLElement>()}
            onHeading={() => {}}
            onClose={() => {}}
            onAnswerStart={() => {}}
            onAnswerFailure={() => {}}
          />,
        ),
      );
      const fields = document.querySelectorAll<HTMLTextAreaElement>("textarea");
      await act(async () => {
        for (const [index, field] of [...fields].entries()) {
          Reflect.set(HTMLTextAreaElement.prototype, "value", `Answer ${index + 1}`, field);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      await act(async () => button("Review answers").click());
      await act(async () => button("Submit answers").click());
      expect(button("Edit answers").disabled).toBe(true);
      await act(async () =>
        button("Edit answers").dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      expect(document.body.textContent).toContain("Review your answers");
      expect(document.querySelector("textarea")).toBeNull();
      expect(vi.mocked(respondToInput).mock.calls[0]?.[0].value).toMatchObject({
        answers: [{ custom: "Answer 1" }, { custom: "Answer 2" }],
      });
      await act(async () => fail(new Error("Cannot submit")));
      expect(button("Edit answers").disabled).toBe(false);
      await act(async () => button("Edit answers").click());
      expect(document.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("Answer 1");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      transcript.remove();
      vi.resetAllMocks();
    }
  },
);

it("preserves the custom draft across presentation changes and a failed answer", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "owner",
    method: "question",
    title: "Question",
    questions: [{ kind: "single", question: "Choose", options: [{ label: "A" }] }],
  };
  vi.mocked(respondToInput).mockRejectedValue(new Error("Cannot submit"));
  const container = document.createElement("div");
  const transcript = document.createElement("div");
  document.body.append(container, transcript);
  const root = createRoot(container);
  const render = (presentation: QuestionPresentation, open: boolean) => (
    <QuestionRequest
      request={request}
      foreground
      connected
      presentation={presentation}
      inlineTarget={transcript}
      open={open}
      returnFocus={createRef<HTMLElement>()}
      onHeading={() => {}}
      onClose={() => {}}
      onAnswerStart={() => {}}
      onAnswerFailure={() => {}}
    />
  );
  try {
    await act(async () => root.render(render("modal", true)));
    await act(async () => document.querySelector<HTMLInputElement>('input[id$="-other"]')!.click());
    const field = document.querySelector<HTMLTextAreaElement>('textarea[id$="-custom"]')!;
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Retained draft", field);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      document.querySelector<HTMLInputElement>('input[id$="-option-0"]')!.click(),
    );
    await act(async () => root.render(render("modal", false)));
    await act(async () => root.render(render("inline", false)));
    expect(transcript.querySelector<HTMLTextAreaElement>('textarea[id$="-custom"]')?.value).toBe(
      "Retained draft",
    );
    const submit = [...transcript.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit answers",
    )!;
    await act(async () => submit.click());
    expect(vi.mocked(respondToInput)).toHaveBeenCalledWith({
      sessionId: "owner",
      id: "request",
      value: {
        answers: [{ selected: ["A"], custom: "", comment: "", skipped: false }],
      },
    });
    expect(transcript.querySelector<HTMLTextAreaElement>('textarea[id$="-custom"]')?.value).toBe(
      "Retained draft",
    );
    await act(async () =>
      transcript.querySelector<HTMLInputElement>('input[id$="-other"]')!.click(),
    );
    expect(transcript.querySelector<HTMLTextAreaElement>('textarea[id$="-custom"]')?.value).toBe(
      "Retained draft",
    );
    await act(async () => root.render(render("modal", true)));
    expect(document.querySelector<HTMLInputElement>('input[id$="-other"]')?.checked).toBe(true);
    expect(document.querySelector<HTMLTextAreaElement>('textarea[id$="-custom"]')?.value).toBe(
      "Retained draft",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    transcript.remove();
    vi.resetAllMocks();
  }
});

it("keeps a modal question open while its answer is being submitted", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "owner",
    method: "question",
    title: "Question",
    questions: [{ kind: "text", question: "Why?" }],
  };
  let finish!: () => void;
  vi.mocked(respondToInput).mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onClose = vi.fn();
  try {
    await act(async () =>
      root.render(
        <QuestionRequest
          request={request}
          foreground
          connected
          presentation="modal"
          inlineTarget={null}
          open
          returnFocus={createRef<HTMLElement>()}
          onHeading={() => {}}
          onClose={onClose}
          onAnswerStart={() => {}}
          onAnswerFailure={() => {}}
        />,
      ),
    );
    const textarea = document.querySelector<HTMLTextAreaElement>("textarea");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!textarea || !descriptor?.set) throw new Error("Missing answer field");
    await act(async () => {
      descriptor.set?.call(textarea, "Answer");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit answers",
    );
    if (!submit) throw new Error("Missing submit action");
    await act(async () => submit.click());
    expect(textarea.disabled).toBe(true);
    expect(
      [...document.querySelectorAll("button")].find(
        (item) => item.textContent === "Cancel question",
      )?.disabled,
    ).toBe(true);
    await act(async () =>
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeTruthy();
    await act(async () => finish());
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
