// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { questionFormFromToolArguments, validateQuestionFormRequest } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { createQuestionFormDraft } from "./question-form-draft";
import { QuestionFormPanel } from "./question-form-panel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("renders and submits unusual field keys in their declared order", async () => {
  const form = questionFormFromToolArguments({
    message: "Choose",
    fields: [
      { key: "2", kind: "text", title: "Second", defaultValue: "" },
      { key: "__proto__", kind: "text", title: "Prototype", defaultValue: "" },
      { key: "1", kind: "text", title: "First", defaultValue: "" },
    ],
  });
  const request = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form,
  });
  const submit = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <QuestionFormPanel
          request={request}
          draft={createQuestionFormDraft(form)}
          onChange={() => {}}
          onSubmit={submit}
          disabled={false}
        />,
      ),
    );
    expect([...container.querySelectorAll("legend")].map((item) => item.textContent)).toEqual([
      "Second",
      "Prototype",
      "First",
    ]);
    const button = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit answers",
    );
    if (!button) throw new Error("Missing submit button.");
    await act(async () => button.click());
    const answers: unknown = submit.mock.calls[0]?.[0]?.answers;
    expect(answers).toEqual(
      Object.fromEntries(
        form.requestedSchema.fieldOrder.map((key) => [key, { kind: "value", value: "" }]),
      ),
    );
    if (!answers || typeof answers !== "object") throw new Error("Missing answers.");
    expect(Object.hasOwn(answers, "__proto__")).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("validates fields, reviews labeled defaults, and confirms skipped answers", async () => {
  const request = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: {
      message: "Choose settings",
      requestedSchema: {
        fieldOrder: ["theme", "note", "optional"],
        properties: {
          theme: {
            type: "string",
            oneOf: [{ const: "navy", title: "Dark blue" }],
            default: "navy",
          },
          note: { type: "string", validation: { required: true } },
          optional: { type: "boolean" },
        },
      },
    },
  });
  const submit = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  function Example() {
    const [draft, setDraft] = useState(() => createQuestionFormDraft(request.form));
    return (
      <QuestionFormPanel
        request={request}
        draft={draft}
        onChange={setDraft}
        onSubmit={submit}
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
    expect(region?.getAttribute("aria-labelledby")).toBe(region?.querySelector("h2")?.id);
    expect(region?.querySelectorAll("fieldset")).toHaveLength(3);
    await act(async () => button("Review answers").click());
    expect(container.textContent).toContain("This field is required. Enter or choose an answer.");
    expect(submit).not.toHaveBeenCalled();
    const note = [...container.querySelectorAll("fieldset")].find((item) =>
      item.querySelector("legend")?.textContent?.includes("note"),
    );
    if (!note) throw new Error("Missing required field.");
    await act(async () => {
      [...note.querySelectorAll("button")]
        .find((item) => item.textContent === "Answer with an empty value")!
        .click();
    });
    await act(async () => button("Review answers").click());
    expect(container.textContent).toContain("Dark blue");
    expect(container.textContent).toContain("(Empty value)");
    expect(container.textContent).toContain("Skipped");
    expect(document.activeElement?.textContent).toBe("Review your answers before submitting.");
    await act(async () => button("Edit answers").click());
    expect(container.querySelector<HTMLInputElement>('input[type="radio"]')?.checked).toBe(true);
    await act(async () => button("Review answers").click());
    await act(async () => button("Submit answers").click());
    expect(submit).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe("Go back");
    await act(async () => button("Go back").click());
    expect(document.activeElement?.textContent).toBe("Submit answers");
    await act(async () => button("Submit answers").click());
    await act(async () => button("Submit with skips").click());
    expect(submit).toHaveBeenCalledWith({
      outcome: "answered",
      answers: {
        theme: { kind: "selected", value: "navy" },
        note: { kind: "value", value: "" },
        optional: { kind: "skipped" },
      },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("distinguishes confirmed decline and cancellation", async () => {
  const request = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: { message: "Choose", requestedSchema: { fieldOrder: [], properties: {} } },
  });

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
        <QuestionFormPanel
          request={request}
          draft={createQuestionFormDraft(request.form)}
          onChange={() => {}}
          onSubmit={submit}
          disabled={false}
        />,
      ),
    );
    await act(async () => button("Decline question").click());
    await act(async () => button("Confirm decline").click());
    expect(submit).toHaveBeenLastCalledWith({ outcome: "declined" });
    await act(async () => button("Go back").click());
    expect(document.activeElement?.textContent).toBe("Decline question");
    await act(async () => button("Cancel question").click());
    await act(async () => button("Confirm cancellation").click());
    expect(submit).toHaveBeenLastCalledWith({ outcome: "cancelled" });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("revalidates changes made while skip confirmation is open", async () => {
  const request = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: {
      message: "Choose",
      requestedSchema: {
        fieldOrder: ["note"],
        properties: { note: { type: "string", allowComment: true } },
      },
    },
  });
  const submit = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Example() {
    const [draft, setDraft] = useState(() => createQuestionFormDraft(request.form));
    return (
      <QuestionFormPanel
        request={request}
        draft={draft}
        onChange={setDraft}
        onSubmit={submit}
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
    const comment = [...container.querySelectorAll("textarea")].find(
      (field) => field.labels?.[0]?.textContent === "Comment",
    );
    if (!comment) throw new Error("Missing comment");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "A comment", comment);
      comment.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Submit with skips").click());
    expect(submit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Remove the comment or provide an answer.");
    expect(comment.getAttribute("aria-invalid")).toBe("true");
    const descriptions = (comment.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(descriptions).toContain("Remove the comment or provide an answer.");
    // The question is read once on the group rather than repeated on each control.
    expect(descriptions).not.toContain("Choose");
    const answer = [...container.querySelectorAll("textarea")].find(
      (field) => field.labels?.[0]?.textContent === "Answer",
    );
    if (!answer) throw new Error("Missing answer");
    const groupContext = (answer.closest("fieldset")?.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(groupContext).toContain("Choose");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "An answer", answer);
      answer.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(comment.getAttribute("aria-invalid")).toBe("false");
    await act(async () => button("Submit answers").click());
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      outcome: "answered",
      answers: { note: { kind: "value", value: "An answer", comment: "A comment" } },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
