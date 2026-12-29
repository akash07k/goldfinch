// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationState, QuestionFormRequest } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { submitQuestionForm } from "../conversation/question-form";
import { toastForeground } from "../feedback/foreground-toast";
import { InputRequests } from "./input-requests";

vi.mock("../conversation/question-form", () => ({ submitQuestionForm: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn(() => true) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each(["modal", "inline"] as const)(
  "passes the saved context default to %s questions",
  async (presentation) => {
    const question: QuestionFormRequest = {
      method: "question-form",
      id: "request",
      sessionId: "session",
      toolCallId: "tool",
      form: {
        message: "Choose",
        context: "Background",
        requestedSchema: {
          fieldOrder: ["enabled"],
          properties: { enabled: { type: "boolean" } },
        },
      },
    };
    const session: ConversationState["session"] = {
      sessionId: "session",
      cwd: "C:\\project",
      status: "ready",
      idle: false,
      inputs: [],
      questions: [question],
      diagnostics: [],
      entries: [],
    };
    const container = document.body.appendChild(document.createElement("div"));
    const target = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <InputRequests
            session={session}
            connected
            questionPresentation={presentation}
            questionContextExpanded={false}
            inlineQuestionsTarget={target}
          />,
        ),
      );
      if (presentation === "modal") {
        const answer = [...document.querySelectorAll("button")].find(
          (item) => item.textContent === "Answer question",
        );
        if (!answer) throw new Error("Missing answer button.");
        await act(async () => answer.click());
      }
      const details = document.querySelector<HTMLDetailsElement>("details");
      expect(details?.querySelector("summary")?.textContent).toBe("Question context");
      expect(details?.open).toBe(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      target.remove();
    }
  },
);

it("retains a removed question while an uncertain answer can be retried", async () => {
  const question: QuestionFormRequest = {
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
  };
  const session = (questions: QuestionFormRequest[]): ConversationState["session"] => ({
    sessionId: "session",
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [],
    questions,
    diagnostics: [],
    entries: [],
  });

  let reject!: (error: Error) => void;
  const send = vi.mocked(submitQuestionForm);
  send.mockReset();
  send.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  send.mockResolvedValueOnce("accepted");
  vi.mocked(toastForeground).mockClear();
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
  const render = (questions: QuestionFormRequest[]) =>
    root.render(
      <InputRequests
        session={session(questions)}
        connected
        questionPresentation="inline"
        inlineQuestionsTarget={target}
      />,
    );
  try {
    await act(async () => render([question]));
    await act(async () => button("Submit answers").click());
    await act(async () => render([]));
    await act(async () => reject(new Error("Connection lost")));
    expect(target.textContent).toContain("The submission outcome may be unknown.");
    expect(toastForeground).not.toHaveBeenCalled();
    const composer = document.body.appendChild(document.createElement("textarea"));
    composer.id = "conversation-draft";
    button("Retry submission").focus();
    await act(async () => button("Retry submission").click());
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(target.textContent).not.toContain("Choose");
    expect(toastForeground).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(composer);
    composer.remove();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    vi.resetAllMocks();
  }
});

it("says an unknown outcome once and lets the user dismiss the question", async () => {
  const question: QuestionFormRequest = {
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
  };
  vi.mocked(submitQuestionForm).mockResolvedValue("unknown");
  vi.mocked(toastForeground).mockReturnValue(true);
  const composer = document.body.appendChild(document.createElement("textarea"));
  composer.id = "conversation-draft";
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
        <InputRequests
          session={{
            sessionId: "session",
            cwd: "C:\\project",
            status: "ready",
            idle: false,
            inputs: [],
            questions: [question],
            diagnostics: [],
            entries: [],
          }}
          connected
          questionPresentation="inline"
          inlineQuestionsTarget={target}
        />,
      ),
    );
    await act(async () => button("Submit answers").click());
    expect(target.textContent).toContain("The question outcome is unknown.");
    expect(target.querySelector('[role="alert"]')?.textContent).toBe("");
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "The question outcome is unknown.",
      "info",
    );
    button("Dismiss").focus();
    await act(async () => button("Dismiss").click());
    expect(target.textContent).toBe("");
    expect(toastForeground).toHaveBeenLastCalledWith("Question dismissed.", "info");
    expect(toastForeground).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(composer);
  } finally {
    await act(async () => root.unmount());
    composer.remove();
    container.remove();
    target.remove();
    vi.resetAllMocks();
  }
});

it("reports a failed inline answer only after its session is left", async () => {
  const question: QuestionFormRequest = {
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
  };
  const session = (sessionId: string): ConversationState["session"] => ({
    sessionId,
    cwd: "C:\\project",
    status: "ready",
    idle: false,
    inputs: [],
    questions: sessionId === "session" ? [question] : [],
    diagnostics: [],
    entries: [],
  });
  const left: ConversationState["background"] = [
    {
      sessionId: "session",
      cwd: "C:\\project",
      status: "ready",
      idle: false,
      waiting: true,
      inputs: [],
      questions: [question],
      diagnostics: [],
    },
  ];
  let reject!: (error: Error) => void;
  vi.mocked(submitQuestionForm).mockReturnValue(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  vi.mocked(toastForeground).mockReturnValue(true);
  const container = document.body.appendChild(document.createElement("div"));
  const target = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (sessionId: string) =>
    root.render(
      <InputRequests
        session={session(sessionId)}
        background={sessionId === "session" ? [] : left}
        connected
        questionPresentation="inline"
        inlineQuestionsTarget={target}
      />,
    );
  try {
    await act(async () => render("session"));
    const submit = [...target.querySelectorAll("button")].find(
      (item) => item.textContent === "Submit answers",
    )!;
    await act(async () => submit.click());
    await act(async () => render("other"));
    await act(async () => reject(new Error("Cannot reach the server")));
    expect(vi.mocked(toastForeground).mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["Cannot reach the server", "error"],
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    vi.resetAllMocks();
  }
});

it.each(["removed first", "answered first"] as const)(
  "does not announce removal of an accepted question when %s",
  async (order) => {
    const question: QuestionFormRequest = {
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
    };
    const session = (questions: QuestionFormRequest[]): ConversationState["session"] => ({
      sessionId: "session",
      cwd: "C:\\project",
      status: "ready",
      idle: false,
      inputs: [],
      questions,
      diagnostics: [],
      entries: [],
    });
    let resolve!: (status: "accepted") => void;
    vi.mocked(submitQuestionForm).mockReturnValue(
      new Promise((complete) => {
        resolve = complete;
      }),
    );
    vi.mocked(toastForeground).mockClear();
    const container = document.body.appendChild(document.createElement("div"));
    const target = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const render = (questions: QuestionFormRequest[]) =>
      root.render(
        <InputRequests
          session={session(questions)}
          connected
          questionPresentation="inline"
          inlineQuestionsTarget={target}
        />,
      );
    try {
      await act(async () => render([question]));
      const submit = [...target.querySelectorAll("button")].find(
        (item) => item.textContent === "Submit answers",
      );
      if (!submit) throw new Error("Missing submit action");
      await act(async () => submit.click());
      if (order === "removed first") await act(async () => render([]));
      await act(async () => resolve("accepted"));
      if (order === "answered first") await act(async () => render([]));
      expect(toastForeground).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      target.remove();
      vi.resetAllMocks();
    }
  },
);
