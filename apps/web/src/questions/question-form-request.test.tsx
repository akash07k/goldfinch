// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { validateQuestionFormRequest } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import { submitQuestionForm } from "../conversation/question-form";
import { QuestionFormRequestView } from "./question-form-request";

vi.mock("../conversation/question-form", () => ({ submitQuestionForm: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each([
  ["modal", true],
  ["modal", false],
  ["inline", true],
  ["inline", false],
] as const)(
  "shows safe, independently expandable context in %s (expanded: %s)",
  async (presentation, expanded) => {
    const request = validateQuestionFormRequest({
      method: "question-form",
      id: "context-request",
      sessionId: "session",
      toolCallId: "tool",
      form: {
        message: "Choose an option",
        context: "**Background** [unsafe](javascript:alert(1))",
        requestedSchema: {
          fieldOrder: ["choice"],
          properties: {
            choice: {
              type: "string",
              title: "Choice",
              description: "Changing this has consequences.",
              context: "Field **details**",
            },
          },
        },
      },
    });
    const container = document.body.appendChild(document.createElement("div"));
    const target = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <QuestionFormRequestView
            request={request}
            foreground
            connected
            presentation={presentation}
            contextExpanded={expanded}
            inlineTarget={target}
            open
            returnFocus={createRef<HTMLElement>()}
            onHeading={() => {}}
            onClose={() => {}}
            onAnswerStart={() => {}}
            onAnswerOutcome={() => {}}
            onAnswerFailure={() => {}}
            onDismiss={() => {}}
            keepFocus={() => {}}
          />,
        ),
      );
      const panel = presentation === "inline" ? target : document.querySelector('[role="dialog"]');
      if (!panel) throw new Error("Missing question panel.");
      const details = [...panel.querySelectorAll("details")];
      expect(details).toHaveLength(2);
      expect(details.map((item) => item.querySelector("summary")?.textContent)).toEqual([
        "Question context",
        "Context for Choice",
      ]);
      expect(details.map((item) => item.open)).toEqual([expanded, expanded]);
      expect(panel.textContent).toContain("Choose an option");
      expect(panel.textContent).toContain("Changing this has consequences.");
      expect(panel.querySelector('a[href^="javascript:"]')).toBeNull();
      expect(details[0]?.querySelector("strong")?.textContent).toBe("Background");
      const answer = panel.querySelector<HTMLTextAreaElement>("textarea");
      if (!answer || !details[0]) throw new Error("Missing question controls.");
      await act(async () => {
        Reflect.set(HTMLTextAreaElement.prototype, "value", "Draft", answer);
        answer.dispatchEvent(new Event("input", { bubbles: true }));
        details[0]!.open = !expanded;
        details[0]!.dispatchEvent(new Event("toggle"));
      });
      expect(details.map((item) => item.open)).toEqual([!expanded, expanded]);
      expect(answer.value).toBe("Draft");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      target.remove();
    }
  },
);

it("retries an uncertain submission with the exact same identity and answer", async () => {
  const request = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: {
      message: "Choose",
      requestedSchema: {
        fieldOrder: ["enabled"],
        properties: { enabled: { type: "boolean", default: false } },
      },
    },
  });

  const send = vi.mocked(submitQuestionForm);
  send.mockReset();
  send.mockRejectedValueOnce(new Error("Connection lost")).mockResolvedValueOnce("accepted");
  const onStart = vi.fn();
  const onOutcome = vi.fn();
  const onFailure = vi.fn();
  const container = document.createElement("div");
  const target = document.createElement("div");
  document.body.append(container, target);
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...target.querySelectorAll("button")].find((item) => item.textContent === text);
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(
        <QuestionFormRequestView
          request={request}
          foreground
          connected
          presentation="inline"
          inlineTarget={target}
          open={false}
          returnFocus={createRef<HTMLElement>()}
          onHeading={() => {}}
          onClose={() => {}}
          onAnswerStart={onStart}
          onAnswerOutcome={onOutcome}
          onAnswerFailure={onFailure}
          onDismiss={() => {}}
          keepFocus={() => {}}
        />,
      ),
    );
    await act(async () => button("Submit answers").click());
    // The form is on screen, so its own alert reports the failure.
    expect(onFailure).not.toHaveBeenCalled();
    expect(target.textContent).toContain("The submission outcome may be unknown.");
    expect(unavailable(button("Submit answers"))).toBe(true);
    await act(async () => button("Retry submission").click());
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      sessionId: "session",
      id: "request",
      response: { outcome: "answered", answers: { enabled: { kind: "value", value: false } } },
    });
    expect(onStart).toHaveBeenCalledTimes(2);
    expect(onOutcome).toHaveBeenCalledWith("accepted");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
  }
});

it("reports a failure that arrives after the form leaves the screen", async () => {
  const request = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: {
      message: "Choose",
      requestedSchema: { fieldOrder: ["note"], properties: { note: { type: "string" } } },
    },
  });
  let reject!: (failure: Error) => void;
  vi.mocked(submitQuestionForm).mockReturnValue(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  const onFailure = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const target = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (presentation: "modal" | "inline") =>
    root.render(
      <QuestionFormRequestView
        request={request}
        foreground
        connected
        presentation={presentation}
        inlineTarget={target}
        open={false}
        returnFocus={createRef<HTMLElement>()}
        onHeading={() => {}}
        onClose={() => {}}
        onAnswerStart={() => {}}
        onAnswerOutcome={() => {}}
        onAnswerFailure={onFailure}
        onDismiss={() => {}}
        keepFocus={() => {}}
      />,
    );
  try {
    await act(async () => render("inline"));
    await act(async () =>
      [...target.querySelectorAll("button")]
        .find((item) => item.textContent === "Submit answers")
        ?.click(),
    );
    await act(async () =>
      [...target.querySelectorAll("button")]
        .find((item) => item.textContent === "Submit with skips")
        ?.click(),
    );
    await act(async () => render("modal"));
    await act(async () => reject(new Error("Connection lost")));
    expect(onFailure).toHaveBeenCalledExactlyOnceWith("Connection lost");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    vi.resetAllMocks();
  }
});

it.each(["modal", "inline"] as const)(
  "keeps the %s question and its answer unchanged while submitting",
  async (presentation) => {
    const request = validateQuestionFormRequest({
      method: "question-form",
      id: "request",
      sessionId: "session",
      toolCallId: "tool",
      form: {
        message: "Choose",
        requestedSchema: {
          fieldOrder: ["enabled"],
          properties: { enabled: { type: "boolean", default: false } },
        },
      },
    });
    let resolve!: (status: "accepted") => void;
    vi.mocked(submitQuestionForm).mockReturnValue(
      new Promise((complete) => {
        resolve = complete;
      }),
    );
    const close = vi.fn();
    const container = document.body.appendChild(document.createElement("div"));
    const target = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <QuestionFormRequestView
            request={request}
            foreground
            connected
            presentation={presentation}
            inlineTarget={target}
            open
            returnFocus={createRef<HTMLElement>()}
            onHeading={() => {}}
            onClose={close}
            onAnswerStart={() => {}}
            onAnswerOutcome={() => {}}
            onAnswerFailure={() => {}}
            onDismiss={() => {}}
            keepFocus={() => {}}
          />,
        ),
      );
      const dialog =
        presentation === "modal" ? document.querySelector<HTMLElement>('[role="dialog"]') : target;
      const submit = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === "Submit answers",
      );
      if (!dialog || !submit) throw new Error("Missing question dialog");
      await act(async () => submit.click());
      expect(
        unavailable(dialog.querySelector<HTMLInputElement>('input[type="radio"]:checked')),
      ).toBe(true);
      await act(async () =>
        dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      expect(close).not.toHaveBeenCalled();
      expect(dialog.querySelector("section")).toBeTruthy();
      await act(async () => resolve("accepted"));
    } finally {
      await act(async () => root.unmount());
      container.remove();
      target.remove();
      vi.resetAllMocks();
    }
  },
);

it("keeps a disconnected answer editable until submission becomes available", async () => {
  const request = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: {
      message: "Choose",
      requestedSchema: { fieldOrder: ["note"], properties: { note: { type: "string" } } },
    },
  });
  vi.mocked(submitQuestionForm).mockResolvedValue("accepted");
  const container = document.body.appendChild(document.createElement("div"));
  const target = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (connected: boolean) =>
    root.render(
      <QuestionFormRequestView
        request={request}
        foreground
        connected={connected}
        presentation="inline"
        inlineTarget={target}
        open={false}
        returnFocus={createRef<HTMLElement>()}
        onHeading={() => {}}
        onClose={() => {}}
        onAnswerStart={() => {}}
        onAnswerOutcome={() => {}}
        onAnswerFailure={() => {}}
        onDismiss={() => {}}
        keepFocus={() => {}}
      />,
    );
  try {
    await act(async () => render(false));
    const field = target.querySelector<HTMLTextAreaElement>("textarea");
    const submit = [...target.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit answers",
    );
    if (!field || !submit) throw new Error("Missing answer controls");
    expect(unavailable(field)).toBe(false);
    expect(unavailable(submit)).toBe(true);
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Draft", field);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => render(true));
    await act(async () => submit.click());
    expect(submitQuestionForm).toHaveBeenCalledWith(
      expect.objectContaining({
        response: { outcome: "answered", answers: { note: { kind: "value", value: "Draft" } } },
      }),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    vi.resetAllMocks();
  }
});

it("keeps a deferred answer when switching from modal to inline presentation", async () => {
  const request = validateQuestionFormRequest({
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: {
      message: "Choose",
      requestedSchema: { fieldOrder: ["note"], properties: { note: { type: "string" } } },
    },
  });
  vi.mocked(submitQuestionForm).mockResolvedValue("accepted");
  const close = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const target = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const returnFocus = createRef<HTMLElement>();
  const render = (presentation: "modal" | "inline", open: boolean) =>
    root.render(
      <QuestionFormRequestView
        request={request}
        foreground
        connected
        presentation={presentation}
        inlineTarget={target}
        open={open}
        returnFocus={returnFocus}
        onHeading={() => {}}
        onClose={close}
        onAnswerStart={() => {}}
        onAnswerOutcome={() => {}}
        onAnswerFailure={() => {}}
        onDismiss={() => {}}
        keepFocus={() => {}}
      />,
    );
  const button = (text: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => render("modal", true));
    const field = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea');
    if (!field) throw new Error("Missing answer field");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "Draft", field);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Handle later").click());
    expect(close).toHaveBeenCalledOnce();
    await act(async () => render("modal", false));
    await act(async () => render("inline", false));
    expect(target.querySelector("textarea")?.value).toBe("Draft");
    await act(async () => button("Submit answers").click());
    expect(submitQuestionForm).toHaveBeenCalledWith(
      expect.objectContaining({
        response: { outcome: "answered", answers: { note: { kind: "value", value: "Draft" } } },
      }),
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    vi.resetAllMocks();
  }
});

it.each(["modal", "inline"] as const)(
  "retains reviewed answers and retry identity in %s presentation",
  async (presentation) => {
    const request = validateQuestionFormRequest({
      method: "question-form",
      id: "request",
      sessionId: "session",
      toolCallId: "tool",
      form: {
        message: "Choose",
        requestedSchema: {
          fieldOrder: ["enabled", "note", "optional"],
          properties: {
            enabled: { type: "boolean", default: false },
            note: { type: "string" },
            optional: { type: "string" },
          },
        },
      },
    });
    const send = vi.mocked(submitQuestionForm);
    send.mockReset();
    send.mockRejectedValueOnce(new Error("Connection lost")).mockResolvedValueOnce("accepted");
    const container = document.body.appendChild(document.createElement("div"));
    const target = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const button = (text: string) => {
      const found = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === text,
      );
      if (!found) throw new Error(`Missing button: ${text}`);
      return found;
    };
    try {
      await act(async () =>
        root.render(
          <QuestionFormRequestView
            request={request}
            foreground
            connected
            presentation={presentation}
            inlineTarget={target}
            open
            returnFocus={createRef<HTMLElement>()}
            onHeading={() => {}}
            onClose={() => {}}
            onAnswerStart={() => {}}
            onAnswerOutcome={() => {}}
            onAnswerFailure={() => {}}
            onDismiss={() => {}}
            keepFocus={() => {}}
          />,
        ),
      );
      const field = [...document.querySelectorAll("fieldset")]
        .find((item) => item.querySelector("legend")?.textContent === "note")
        ?.querySelector("textarea");
      if (!field) throw new Error("Missing answer field");
      await act(async () => {
        Reflect.set(HTMLTextAreaElement.prototype, "value", "Draft", field);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => button("Review answers").click());
      expect(document.body.textContent).toContain("Draft");
      await act(async () =>
        button("Edit answers").dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      const restored = [...document.querySelectorAll("fieldset")]
        .find((item) => item.querySelector("legend")?.textContent === "note")
        ?.querySelector("textarea");
      expect(restored?.value).toBe("Draft");
      await act(async () =>
        button("Cancel question").dispatchEvent(
          new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
        ),
      );
      expect(document.body.textContent).toContain("Cancel this question?");
      await act(async () =>
        button("Go back").dispatchEvent(
          new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
        ),
      );
      expect(document.activeElement).toBe(button("Cancel question"));
      await act(async () => button("Cancel question").click());
      const heading = document.querySelector<HTMLElement>("h2");
      if (!heading) throw new Error("Missing question heading");
      heading.focus();
      await act(async () =>
        heading.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        ),
      );
      expect(document.activeElement).toBe(heading);
      await act(async () => button("Submit answers").click());
      await act(async () => button("Submit with skips").click());
      expect(document.body.textContent).toContain("The submission outcome may be unknown.");
      expect(send.mock.calls[0]?.[0].response).toEqual({
        outcome: "answered",
        answers: {
          enabled: { kind: "value", value: false },
          note: { kind: "value", value: "Draft" },
          optional: { kind: "skipped" },
        },
      });
      await act(async () => button("Retry submission").click());
      expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      target.remove();
      vi.resetAllMocks();
    }
  },
);
