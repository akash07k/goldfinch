// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { questionFormFromToolArguments, validateQuestionRecoveryRecord } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { writeClipboardText } from "../platform/clipboard";
import { announceForeground } from "../feedback/foreground-announcement";
import { setRemoteController, setRemoteMode } from "../platform/http";
import { dismissQuestionRecovery, loadQuestionRecovery } from "./question-recovery-api";
import { QuestionRecovery } from "./question-recovery";
import { publishQuestionRecoveryChange } from "./question-recovery-events";
import { createSessionReferences } from "../sessions/session-references";
import { SessionReferencesProvider } from "../sessions/session-references-provider";

vi.mock("../platform/clipboard", () => ({ writeClipboardText: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("./question-recovery-api", () => ({
  dismissQuestionRecovery: vi.fn(),
  loadQuestionRecovery: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const savedAnswer = validateQuestionRecoveryRecord({
  sessionId: "session",
  requestId: "request",
  toolCallId: "tool",
  submissionId: "submission",
  form: { message: "Question", requestedSchema: { fieldOrder: [], properties: {} } },
  response: { outcome: "declined" },
  provenance: { kind: "user" },
});

it("hides empty recovery controls and discovers a later saved answer", async () => {
  vi.mocked(loadQuestionRecovery)
    .mockResolvedValueOnce({ records: [], unreadable: 0 })
    .mockResolvedValueOnce({ records: [savedAnswer], unreadable: 0 });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<QuestionRecovery connected />));
    expect(container.querySelector('[aria-label="Saved question answers"]')).toBeNull();
    await act(async () => publishQuestionRecoveryChange());
    expect(container.textContent).toContain("Review saved answers (1)");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("focuses dismissal confirmation and restores focus when keeping an answer", async () => {
  const secondAnswer = { ...savedAnswer, requestId: "another-request" };
  vi.mocked(loadQuestionRecovery).mockResolvedValue({
    records: [savedAnswer, secondAnswer],
    unreadable: 0,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string, scope: ParentNode = container) => {
    const found = [...scope.querySelectorAll("button")].find((item) => item.textContent === text);
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => root.render(<QuestionRecovery connected />));
    const details = container.querySelector("details");
    if (!details) throw new Error("Missing saved answers");
    details.open = true;
    const answer = [...details.querySelectorAll("section")].find((section) =>
      section.textContent?.includes("another-request"),
    );
    if (!answer) throw new Error("Missing second saved answer");
    button("Dismiss saved answer", answer).focus();
    await act(async () => button("Dismiss saved answer", answer).click());
    const keep = button("Keep answer", answer);
    expect(document.activeElement).toBe(keep);
    const description = document.getElementById(keep.getAttribute("aria-describedby") ?? "");
    expect(description?.textContent).toContain("Dismiss it anyway?");
    await act(async () =>
      keep.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.activeElement).toBe(button("Dismiss saved answer", answer));
    expect(dismissQuestionRecovery).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("keeps a dismissal confirmation open while saved answers refresh", async () => {
  vi.mocked(loadQuestionRecovery).mockImplementation(async () => ({
    records: [{ ...savedAnswer }],
    unreadable: 0,
  }));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((item) => item.textContent === text);
  try {
    await act(async () => root.render(<QuestionRecovery connected />));
    await act(async () => button("Dismiss saved answer")!.click());
    await act(async () => publishQuestionRecoveryChange());
    expect(loadQuestionRecovery).toHaveBeenCalledTimes(2);
    expect(button("Keep answer")).toBeDefined();
    expect(document.activeElement).toBe(button("Keep answer"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("names the sessions of a saved answer when they are known", async () => {
  vi.mocked(loadQuestionRecovery).mockResolvedValue({
    records: [{ ...savedAnswer, provenance: { kind: "agent", sessionId: "helper" } }],
    unreadable: 0,
  });
  const references = createSessionReferences();
  references.setConversation({
    type: "conversation-state",
    session: null,
    background: [
      { sessionId: "session", name: "Release notes" },
      { sessionId: "helper", name: "Reviewer" },
    ],
  } as unknown as Parameters<typeof references.setConversation>[0]);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SessionReferencesProvider references={references}>
          <QuestionRecovery connected />
        </SessionReferencesProvider>,
      ),
    );
    expect(container.textContent).toContain("Session: Release notes");
    expect(container.textContent).toContain("Answered by: Session Reviewer");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("keeps focus on the page when saved answers holding it disappear", async () => {
  const secondAnswer = { ...savedAnswer, requestId: "another-request" };
  vi.mocked(loadQuestionRecovery)
    .mockResolvedValueOnce({ records: [savedAnswer, secondAnswer], unreadable: 0 })
    .mockResolvedValueOnce({ records: [savedAnswer], unreadable: 0 });
  const conversation = document.body.appendChild(document.createElement("section"));
  conversation.setAttribute("aria-labelledby", "conversation-title");
  conversation.tabIndex = -1;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (text: string) =>
    [...container.querySelectorAll("button")].findLast((item) => item.textContent === text)!;
  try {
    await act(async () => root.render(<QuestionRecovery connected />));
    button("Copy answer").focus();
    await act(async () => publishQuestionRecoveryChange());
    expect(document.activeElement).toBe(button("Check saved answers"));
    await act(async () => root.render(<QuestionRecovery connected={false} />));
    expect(document.activeElement).toBe(conversation);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    conversation.remove();
    vi.resetAllMocks();
  }
});

it("retains saved answers when a refresh fails and permits retry", async () => {
  vi.mocked(loadQuestionRecovery)
    .mockResolvedValueOnce({ records: [savedAnswer], unreadable: 0 })
    .mockRejectedValueOnce(new Error("Refresh failed"))
    .mockResolvedValueOnce({ records: [savedAnswer], unreadable: 0 });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<QuestionRecovery connected />));
    await act(async () => publishQuestionRecoveryChange());
    expect(container.textContent).toContain("Refresh failed");
    expect(container.textContent).toContain("Review saved answers (1)");
    const retry = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Check saved answers",
    );
    if (!retry) throw new Error("Missing saved-answer retry");
    await act(async () => retry.click());
    expect(container.textContent).not.toContain("Refresh failed");
    expect(container.textContent).toContain("Review saved answers (1)");
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("1 saved answer.");
    expect(
      [...container.querySelectorAll("details button")].map((item) =>
        item.getAttribute("aria-label"),
      ),
    ).toEqual(["Copy answer 1: Question", "Dismiss saved answer 1: Question"]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("offers retry for a failed initial load and retains unreadable warnings", async () => {
  vi.mocked(loadQuestionRecovery)
    .mockRejectedValueOnce(new Error("Cannot load saved answers."))
    .mockResolvedValueOnce({ records: [], unreadable: 1 });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<QuestionRecovery connected />));
    expect(container.textContent).toContain("Cannot load saved answers.");
    const retry = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Check saved answers",
    );
    if (!retry) throw new Error("Missing saved-answer retry");
    await act(async () => retry.click());
    expect(container.textContent).toContain("Some saved answers could not be read");
    expect(container.textContent).toContain("Check saved answers");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("ignores an earlier empty load that finishes after a change", async () => {
  let finish!: (value: { records: (typeof savedAnswer)[]; unreadable: number }) => void;
  vi.mocked(loadQuestionRecovery)
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    .mockResolvedValueOnce({ records: [savedAnswer], unreadable: 0 });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<QuestionRecovery connected />));
    await act(async () => publishQuestionRecoveryChange());
    expect(container.textContent).toContain("Review saved answers (1)");
    await act(async () => finish({ records: [], unreadable: 0 }));
    expect(container.textContent).toContain("Review saved answers (1)");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("does not show a previous backend's answers after reconnecting to another owner", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  vi.mocked(loadQuestionRecovery)
    .mockResolvedValueOnce({ records: [savedAnswer], unreadable: 0 })
    .mockRejectedValueOnce(new Error("Cannot load saved answers."));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<QuestionRecovery connected />));
    expect(container.textContent).toContain("Review saved answers (1)");
    setRemoteController(undefined);
    await act(async () => root.render(<QuestionRecovery connected={false} />));
    setRemoteController("second");
    await act(async () => root.render(<QuestionRecovery connected />));
    expect(container.textContent).toContain("Cannot load saved answers.");
    expect(container.textContent).not.toContain("Review saved answers");
  } finally {
    await act(async () => root.unmount());
    setRemoteMode(false);
    container.remove();
    vi.resetAllMocks();
  }
});

it("does not resurrect a dismissed answer from an earlier refresh", async () => {
  let finish!: (value: { records: (typeof savedAnswer)[]; unreadable: number }) => void;
  vi.mocked(loadQuestionRecovery)
    .mockResolvedValueOnce({ records: [savedAnswer], unreadable: 0 })
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    .mockResolvedValueOnce({ records: [], unreadable: 0 });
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
    await act(async () => publishQuestionRecoveryChange());
    await act(async () => button("Dismiss saved answer").click());
    await act(async () => button("Confirm dismissal").click());
    await act(async () => finish({ records: [savedAnswer], unreadable: 0 }));
    expect(container.textContent).not.toContain("Review saved answers");
    expect(container.textContent).toContain("Saved answer dismissed.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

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
    const exact = details.querySelector("details");
    expect(exact?.textContent).toContain("Request: request");
    expect(exact?.textContent).toContain("Tool call: tool-call");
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
    expect(document.activeElement).toBe(button("Check saved answers"));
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
