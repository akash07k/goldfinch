// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { questionFormFromToolArguments, validateQuestionRecoveryRecord } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { writeClipboardText } from "../platform/clipboard";
import { dismissQuestionRecovery, loadQuestionRecovery } from "./question-recovery-api";
import { QuestionRecovery } from "./question-recovery";

vi.mock("../platform/clipboard", () => ({ writeClipboardText: vi.fn() }));
vi.mock("./question-recovery-api", () => ({
  dismissQuestionRecovery: vi.fn(),
  loadQuestionRecovery: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("offers explicit review, copying, and dismissal of an unavailable session answer", async () => {
  const record = validateQuestionRecoveryRecord({
    sessionId: "missing-session",
    requestId: "request",
    toolCallId: "tool-call",
    submissionId: "submission",
    form: questionFormFromToolArguments({
      message: "Choose",
      fields: [
        {
          key: "2",
          kind: "single",
          title: "Theme",
          options: [{ value: "navy", label: "Dark blue" }],
        },
        { key: "__proto__", kind: "boolean", title: "Enabled" },
        { key: "1", kind: "text", title: "Note" },
      ],
    }),
    response: {
      outcome: "answered",
      answers: Object.fromEntries([
        ["2", { kind: "selected", value: "navy" }],
        ["__proto__", { kind: "value", value: false }],
        ["1", { kind: "value", value: "" }],
      ]),
    },
    provenance: { kind: "user" },
  });
  vi.mocked(loadQuestionRecovery)
    .mockResolvedValueOnce({ records: [record], unreadable: 1 })
    .mockResolvedValue({ records: [], unreadable: 1 });
  vi.mocked(writeClipboardText).mockResolvedValue(true);
  vi.mocked(dismissQuestionRecovery).mockResolvedValue("removed");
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
    await act(async () => root.render(<QuestionRecovery connected />));
    const details = container.querySelector("details");
    if (!details) throw new Error("Missing saved answers.");
    expect(details.open).toBe(false);
    expect(container.textContent).toContain("Some saved answers could not be read");
    expect(details.textContent).toContain("Session: missing-session");
    expect(details.textContent).toContain("Request: request");
    expect(details.textContent).toContain("Tool call: tool-call");
    expect(details.textContent).toContain("Dark blue");
    expect(details.textContent).toContain("false");
    expect([...details.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual([
      "Theme",
      "Enabled",
      "Note",
    ]);
    expect(details.querySelector("pre")?.textContent).toBe(
      JSON.stringify(record.response, null, 2),
    );
    await act(async () => button("Copy answer").click());
    expect(writeClipboardText).toHaveBeenCalledWith(JSON.stringify(record.response, null, 2));
    await act(async () => button("Dismiss saved answer").click());
    expect(dismissQuestionRecovery).not.toHaveBeenCalled();
    await act(async () => button("Confirm dismissal").click());
    expect(dismissQuestionRecovery).toHaveBeenCalledWith(record);
    expect(container.textContent).toContain("Saved answer dismissed.");
    expect(container.querySelector("details")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("keeps the answer and reports a dismissal failure", async () => {
  const record = validateQuestionRecoveryRecord({
    sessionId: "session",
    requestId: "request",
    toolCallId: "tool",
    submissionId: "submission",
    form: { message: "Question", requestedSchema: { fieldOrder: [], properties: {} } },
    response: { outcome: "declined" },
    provenance: { kind: "user" },
  });
  vi.mocked(loadQuestionRecovery).mockResolvedValue({ records: [record], unreadable: 0 });
  vi.mocked(dismissQuestionRecovery).mockRejectedValue(new Error("Cannot dismiss saved answer."));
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
    await act(async () => root.render(<QuestionRecovery connected />));
    await act(async () => button("Dismiss saved answer").click());
    await act(async () => button("Confirm dismissal").click());
    expect(container.textContent).toContain("Cannot dismiss saved answer.");
    expect(container.textContent).toContain("Outcome: declined");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
