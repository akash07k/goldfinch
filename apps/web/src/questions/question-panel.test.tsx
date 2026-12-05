// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { InputRequest } from "contracts";
import { emptyQuestionDraft } from "./question-draft";
import { QuestionPanel } from "./question-panel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each(["complete", "skipped", "comment-only"] as const)(
  "supports direct batch submission with %s answers",
  async (scenario) => {
    const request: Extract<InputRequest, { method: "question" }> = {
      id: "request",
      sessionId: "session",
      method: "question",
      title: "Questions",
      questions: [
        { kind: "single", question: "Choose", options: [{ label: "A" }] },
        { kind: "text", question: "Explain" },
      ],
    };
    const answers = [
      { selected: ["A"], custom: "", comment: "", skipped: false, customSelected: false },
      {
        selected: [],
        custom: scenario === "complete" ? "Answer" : "",
        comment: scenario === "comment-only" ? "Comment" : "",
        skipped: false,
        customSelected: false,
      },
    ];
    const submit = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const button = (text: string) => {
      const found = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === text,
      );
      if (!found) throw new Error(`Missing button: ${text}`);
      return found;
    };
    try {
      await act(async () =>
        root.render(
          <QuestionPanel
            request={request}
            answers={answers}
            onChange={() => {}}
            onSubmit={submit}
            onCancel={() => {}}
            disabled={false}
          />,
        ),
      );
      expect(button("Review answers")).toBeTruthy();
      await act(async () => button("Submit answers").click());
      if (scenario === "comment-only") {
        expect(container.textContent).toContain("Add an answer or remove its comment");
        expect(submit).not.toHaveBeenCalled();
      } else {
        if (scenario === "skipped") {
          expect(submit).not.toHaveBeenCalled();
          expect(container.textContent).toContain("Submit with unanswered questions skipped?");
          await act(async () => button("Submit with skips").click());
        }
        expect(submit).toHaveBeenCalledExactlyOnceWith({
          answers: [
            { selected: ["A"], custom: "", comment: "", skipped: false },
            {
              selected: [],
              custom: answers[1]!.custom,
              comment: answers[1]!.comment,
              skipped: scenario === "skipped",
            },
          ],
        });
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("reviews a batch, retains edits and confirms skipped answers", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "session",
    method: "question",
    title: "Questions",
    questions: [
      {
        kind: "single",
        question: "Choose",
        context: "Context",
        options: [{ label: "A", description: "About A", recommended: true }, { label: "B" }],
      },
      { kind: "text", question: "Explain" },
    ],
  };
  const submit = vi.fn();
  const cancel = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Example() {
    const [answers, setAnswers] = useState(() => emptyQuestionDraft(request));
    return (
      <QuestionPanel
        request={request}
        answers={answers}
        onChange={setAnswers}
        onSubmit={submit}
        onCancel={cancel}
        disabled={false}
      />
    );
  }
  const button = (text: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => root.render(<Example />));
    const region = container.querySelector("section[aria-labelledby]");
    expect(region?.getAttribute("aria-labelledby")).toBe(container.querySelector("h2")?.id);
    expect(region?.querySelectorAll("section[aria-labelledby]")).toHaveLength(0);
    expect(region?.querySelector("fieldset legend")?.textContent).toBe("Choose - Choose one");
    expect(container.textContent).toContain("Question 1 of 2: Choose");
    expect(container.textContent).toContain("Question 2 of 2: Explain");
    expect(container.textContent).toContain("A (Recommended)");
    expect(container.textContent).toContain("About A");
    const radio = container.querySelector<HTMLInputElement>('input[type="radio"]')!;
    expect(radio.checked).toBe(false);
    await act(async () => radio.click());
    button("Review answers").focus();
    await act(async () => button("Review answers").click());
    expect(document.activeElement?.textContent).toBe("Review your answers before submitting.");
    expect(container.textContent).toContain("Selected: A");
    expect(container.textContent).toContain("Skipped");
    await act(async () => button("Edit answers").click());
    expect(container.querySelector<HTMLInputElement>('input[type="radio"]')?.checked).toBe(true);
    await act(async () => button("Review answers").click());
    await act(async () => button("Submit answers").click());
    expect(submit).not.toHaveBeenCalled();
    await act(async () => button("Submit with skips").click());
    expect(submit).toHaveBeenCalledWith({
      answers: [
        { selected: ["A"], custom: "", comment: "", skipped: false },
        { selected: [], custom: "", comment: "", skipped: true },
      ],
    });
    expect(cancel).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("revalidates edits made while skip confirmation is open", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "session",
    method: "question",
    title: "Questions",
    questions: [
      { kind: "single", question: "Choose", options: [{ label: "A" }] },
      { kind: "text", question: "Explain" },
    ],
  };
  const submit = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Example() {
    const [answers, setAnswers] = useState(() => emptyQuestionDraft(request));
    return (
      <QuestionPanel
        request={request}
        answers={answers}
        onChange={setAnswers}
        onSubmit={submit}
        onCancel={() => {}}
        disabled={false}
      />
    );
  }
  const button = (text: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => root.render(<Example />));
    await act(async () => button("Submit answers").click());
    const comment = container.querySelector<HTMLTextAreaElement>('textarea[id$="-comment"]');
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!comment || !descriptor?.set) throw new Error("Missing comment field");
    await act(async () => {
      descriptor.set?.call(comment, "A comment without an answer");
      comment.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Submit with skips").click());
    expect(submit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Add an answer or remove its comment");
    expect(container.textContent).not.toContain("Submit with unanswered questions skipped?");
    expect(document.activeElement).toBe(comment);
    expect(comment.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(comment.getAttribute("aria-describedby")!)?.textContent,
    ).toContain("Add an answer or remove its comment");

    await act(async () =>
      container.querySelector<HTMLInputElement>('input[type="radio"]')!.click(),
    );
    expect(comment.hasAttribute("aria-invalid")).toBe(false);
    await act(async () => button("Submit answers").click());
    await act(async () => button("Submit with skips").click());
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      answers: [
        { selected: ["A"], custom: "", comment: "A comment without an answer", skipped: false },
        { selected: [], custom: "", comment: "", skipped: true },
      ],
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps a single-choice custom draft separate from a supplied answer", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "session",
    method: "question",
    title: "Questions",
    questions: [
      {
        kind: "single",
        question: "Choose",
        options: [{ label: "Other (custom answer)", description: "Supplied option" }],
      },
      { kind: "text", question: "Explain" },
    ],
  };
  const submit = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Example() {
    const [answers, setAnswers] = useState(() => emptyQuestionDraft(request));
    return (
      <QuestionPanel
        request={request}
        answers={answers}
        onChange={setAnswers}
        onSubmit={submit}
        onCancel={() => {}}
        disabled={false}
      />
    );
  }
  const button = (text: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  const input = (suffix: string) => {
    const found = container.querySelector<HTMLInputElement>(`input[id$="${suffix}"]`);
    if (!found) throw new Error(`Missing input: ${suffix}`);
    return found;
  };
  try {
    await act(async () => root.render(<Example />));
    const supplied = input("-option-0");
    const other = input("-other");
    expect(supplied.getAttribute("aria-label")).not.toBe(other.getAttribute("aria-label"));
    expect(container.querySelector(`label[for="${supplied.id}"]`)?.textContent).not.toBe(
      container.querySelector(`label[for="${other.id}"]`)?.textContent,
    );
    const custom = container.querySelector<HTMLTextAreaElement>('textarea[id$="-custom"]')!;
    const comment = container.querySelector<HTMLTextAreaElement>('textarea[id$="-comment"]')!;
    const textAnswer = [...container.querySelectorAll("textarea")].at(-1)!;
    expect(container.querySelector(`label[for="${custom.id}"]`)?.textContent).toContain(
      "Question 1",
    );
    expect(container.querySelector(`label[for="${comment.id}"]`)?.textContent).toContain(
      "Question 1",
    );
    expect(container.querySelector(`label[for="${textAnswer.id}"]`)?.textContent).toContain(
      "Question 2",
    );
    await act(async () => other.click());
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "My custom draft", custom);
      custom.dispatchEvent(new Event("input", { bubbles: true }));
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Explanation", textAnswer);
      textAnswer.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => supplied.click());
    expect(custom.value).toBe("My custom draft");
    expect(custom.disabled).toBe(true);
    expect(container.textContent).toContain("custom answer is not selected");
    const descriptions = supplied.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(descriptions.map((id) => document.getElementById(id)?.textContent)).toEqual([
      "Supplied option",
      expect.stringContaining("custom answer is not selected"),
    ]);
    await act(async () => button("Review answers").click());
    expect(container.textContent).toContain("Selected: Other (custom answer)");
    expect(container.textContent).not.toContain("My custom draft");
    await act(async () => button("Submit answers").click());
    expect(submit).toHaveBeenLastCalledWith({
      answers: [
        { selected: ["Other (custom answer)"], custom: "", comment: "", skipped: false },
        { selected: [], custom: "Explanation", comment: "", skipped: false },
      ],
    });
    await act(async () => button("Edit answers").click());
    await act(async () => input("-other").click());
    expect(container.querySelector<HTMLTextAreaElement>('textarea[id$="-custom"]')?.value).toBe(
      "My custom draft",
    );
    await act(async () => button("Submit answers").click());
    expect(submit).toHaveBeenLastCalledWith({
      answers: [
        { selected: [], custom: "My custom draft", comment: "", skipped: false },
        { selected: [], custom: "Explanation", comment: "", skipped: false },
      ],
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("treats an empty Other as unanswered and rejects a comment alone", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "session",
    method: "question",
    title: "Question",
    questions: [{ kind: "single", question: "Choose", options: [{ label: "A" }] }],
  };
  const submit = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Example() {
    const [answers, setAnswers] = useState(() => emptyQuestionDraft(request));
    return (
      <QuestionPanel
        request={request}
        answers={answers}
        onChange={setAnswers}
        onSubmit={submit}
        onCancel={() => {}}
        disabled={false}
      />
    );
  }
  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === text)!;
  try {
    await act(async () => root.render(<Example />));
    await act(async () =>
      container.querySelector<HTMLInputElement>('input[id$="-other"]')!.click(),
    );
    const comment = container.querySelector<HTMLTextAreaElement>('textarea[id$="-comment"]')!;
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Comment", comment);
      comment.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Submit answers").click());
    expect(submit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Add an answer or remove its comment");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "", comment);
      comment.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Submit answers").click());
    expect(submit).not.toHaveBeenCalled();
    await act(async () => button("Submit with skips").click());
    expect(submit).toHaveBeenCalledWith({
      answers: [{ selected: [], custom: "", comment: "", skipped: true }],
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("confirms cancellation and a skipped single question", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "session",
    method: "question",
    title: "Question",
    questions: [{ kind: "text", question: "Why?" }],
  };
  const submit = vi.fn();
  const cancel = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(
        <QuestionPanel
          request={request}
          answers={emptyQuestionDraft(request)}
          onChange={() => {}}
          onSubmit={submit}
          onCancel={cancel}
          disabled={false}
        />,
      ),
    );
    await act(async () => button("Cancel question").click());
    expect(cancel).not.toHaveBeenCalled();
    await act(async () => button("Go back").click());
    await act(async () => button("Submit answers").click());
    expect(submit).not.toHaveBeenCalled();
    await act(async () => button("Submit with skips").click());
    expect(submit).toHaveBeenCalledWith({
      answers: [{ selected: [], custom: "", comment: "", skipped: true }],
    });

    await act(async () => button("Go back").click());
    await act(async () => button("Cancel question").click());
    await act(async () => button("Confirm cancellation").click());
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps answers editable while submissions are unavailable", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "session",
    method: "question",
    title: "Question",
    questions: [{ kind: "text", question: "Why?" }],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <QuestionPanel
          request={request}
          answers={emptyQuestionDraft(request)}
          onChange={() => {}}
          onSubmit={() => {}}
          onCancel={() => {}}
          disabled
        />,
      ),
    );
    expect(container.querySelector("textarea")?.disabled).toBe(false);
    expect(
      [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Submit answers",
      )?.disabled,
    ).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("submits multiple selections together with custom text and a comment", async () => {
  const request: Extract<InputRequest, { method: "question" }> = {
    id: "request",
    sessionId: "session",
    method: "question",
    title: "Question",
    questions: [
      { kind: "multiple", question: "Choose", options: [{ label: "A" }, { label: "B" }] },
    ],
  };
  const submit = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Example() {
    const [answers, setAnswers] = useState(() => emptyQuestionDraft(request));
    return (
      <QuestionPanel
        request={request}
        answers={answers}
        onChange={setAnswers}
        onSubmit={submit}
        onCancel={vi.fn()}
        disabled={false}
      />
    );
  }
  try {
    await act(async () => root.render(<Example />));
    const [first, second] = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    await act(async () => {
      first!.click();
      second!.click();
    });
    const [custom, comment] = container.querySelectorAll<HTMLTextAreaElement>("textarea");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!descriptor?.set || !custom || !comment) throw new Error("Missing answer fields");
    await act(async () => {
      descriptor.set?.call(custom, "Other");
      custom.dispatchEvent(new Event("input", { bubbles: true }));
      descriptor.set?.call(comment, "Context");
      comment.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submitButton = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit answers",
    );
    if (!submitButton) throw new Error("Missing submit button");
    await act(async () => submitButton.click());
    expect(submit).toHaveBeenCalledWith({
      answers: [{ selected: ["A", "B"], custom: "Other", comment: "Context", skipped: false }],
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
