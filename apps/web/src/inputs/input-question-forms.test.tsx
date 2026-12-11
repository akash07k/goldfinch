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

it("retains a removed question while an uncertain answer can be retried", async () => {
  const question: QuestionFormRequest = {
    method: "question-form",
    id: "request",
    sessionId: "session",
    toolCallId: "tool",
    form: {
      message: "Choose",
      requestedSchema: { properties: { enabled: { type: "boolean", default: false } } },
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
    await act(async () => button("Retry submission").click());
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(target.textContent).not.toContain("Choose");
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    target.remove();
    vi.resetAllMocks();
  }
});
