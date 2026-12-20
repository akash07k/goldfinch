// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vite-plus/test";
import { loadCommandArguments, sendConversation } from "../conversation/conversation";
import { announceForeground } from "../feedback/foreground-announcement";
import { input, key } from "./composer-integration.fixture";
import { container, render } from "./composer-integration.setup";

vi.mock("./completion/composer-caret-lines", () => ({ hasVisualLine: vi.fn() }));
vi.mock("../conversation/conversation", () => ({
  acknowledgeQueueRecall: vi.fn(),
  loadCommandArguments: vi.fn(),
  loadSessionCommands: vi.fn(),
  loadSessionPaths: vi.fn(),
  loadSessionHistory: vi.fn(),
  navigateSessionHistory: vi.fn(),
  recallConversationQueues: vi.fn(),
  sendConversation: vi.fn(),
  stopConversation: vi.fn(),
  stopConversationForHistory: vi.fn(),
}));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
it.each(["Tab", "Enter", "Ctrl+Q", "click"])(
  "keeps the command focused but prevents %s while initial arguments load",
  async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
    const editor = await render();
    await input(editor, "/fixture");
    await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
    const active = editor.getAttribute("aria-activedescendant");
    const option = document.getElementById(active ?? "");
    expect(option).not.toBeNull();
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(editor, {
      attributes: true,
      attributeFilter: ["aria-activedescendant", "aria-expanded"],
    });
    vi.mocked(loadCommandArguments).mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );

    await input(editor, "/fixture ");
    observer.disconnect();
    expect(editor.getAttribute("aria-activedescendant")).toBe(active);
    expect(document.getElementById(active ?? "")).toBe(option);
    expect(editor.getAttribute("aria-expanded")).toBe("true");
    expect(changes).toEqual([]);
    vi.mocked(announceForeground).mockClear();
    if (action === "click") await act(async () => option?.click());
    else if (action === "Ctrl+Q") await key(editor, "q", { ctrlKey: true });
    else await key(editor, action);
    expect(editor.value).toBe("/fixture ");
    expect(sendConversation).not.toHaveBeenCalled();
    expect(announceForeground).toHaveBeenCalledWith("Waiting for suggestions.");

    observer.observe(editor, { attributes: true, attributeFilter: ["aria-activedescendant"] });
    await act(async () => finish([{ value: "authorize", label: "authorize" }]));
    observer.disconnect();
    expect(editor.value).toBe("/fixture ");
    expect(document.body.textContent).toContain("authorize");
    const next = editor.getAttribute("aria-activedescendant");
    expect(next).not.toBe(active);
    expect(document.getElementById(next ?? "")?.textContent).toBe("authorize");
    expect(changes).toHaveLength(1);
    await key(editor, "Tab");
    expect(editor.value).toBe("/fixture authorize");
  },
);

it("retains the command through successive argument requests and ignores stale results", async () => {
  let finishOld!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  const editor = await render();
  await input(editor, "/fixture");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  const active = editor.getAttribute("aria-activedescendant");
  const option = document.getElementById(active ?? "");
  vi.mocked(loadCommandArguments)
    .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

  await input(editor, "/fixture ");
  await input(editor, "/fixture a");
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);
  expect(document.getElementById(active ?? "")).toBe(option);
  await act(async () => finishOld([{ value: "old", label: "Old" }]));
  expect(document.body.textContent).not.toContain("Old");
  await act(async () => finish([{ value: "authorize", label: "authorize" }]));
  expect(document.body.textContent).toContain("authorize");
  expect(editor.value).toBe("/fixture a");
});

it("dismisses a retained command while initial arguments load", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  const editor = await render();
  await input(editor, "/fixture");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture ");
  await key(editor, "Escape");
  await act(async () => finish([{ value: "authorize", label: "authorize" }]));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(document.body.textContent).not.toContain("authorize");
  expect(editor.value).toBe("/fixture ");
});

it("closes the retained command when initial arguments are empty", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  const editor = await render();
  await input(editor, "/fixture");
  await vi.waitFor(() => expect(document.body.textContent).toContain("/fixture"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture ");
  await act(async () => finish([]));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(announceForeground).toHaveBeenCalledWith("No suggestions.");
  await key(editor, "Enter");
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "/fixture " });
});

it("keeps the active argument suggestion stable when the same result is refreshed", async () => {
  const suggestion = { value: "authorize", label: "authorize" };
  let finishOld!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([suggestion]);
  const editor = await render();
  await input(editor, "/fixture a");
  await vi.waitFor(() => expect(document.body.textContent).toContain("authorize"));
  const active = editor.getAttribute("aria-activedescendant");
  const option = document.getElementById(active ?? "");
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((records) => changes.push(...records));
  observer.observe(editor, {
    attributes: true,
    attributeFilter: ["aria-activedescendant", "aria-expanded"],
  });
  const list = option?.closest('[role="listbox"]');
  if (!list) throw new Error("Missing suggestion list");
  observer.observe(list, {
    attributes: true,
    subtree: true,
    attributeFilter: ["aria-busy", "aria-disabled", "aria-selected"],
  });
  vi.mocked(loadCommandArguments)
    .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));

  await input(editor, "/fixture au");
  await input(editor, "/fixture aut");
  await act(async () => finishOld([{ value: "old", label: "old result" }]));
  expect(document.body.textContent).not.toContain("old result");
  await act(async () => finish([suggestion]));
  observer.disconnect();

  expect(document.getElementById(active ?? "")).toBe(option);
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);
  expect(changes).toEqual([]);
  expect(document.activeElement).toBe(editor);
});

it("announces changed argument results without repeating unchanged results", async () => {
  const first = {
    value: "authorize",
    label: "authorize",
    description: "Allow this session",
  };
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([
    first,
    { value: "onboard", label: "onboard" },
  ]);
  const editor = await render();
  await input(editor, "/fixture ");
  await vi.waitFor(() => expect(document.body.textContent).toContain("onboard"));
  const active = editor.getAttribute("aria-activedescendant");
  vi.mocked(announceForeground).mockClear();
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([first]);
  await input(editor, "/fixture a");
  await vi.waitFor(() =>
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
      "authorize — Allow this session 1 of 1",
    ),
  );
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);

  vi.mocked(announceForeground).mockClear();
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([first]);
  await input(editor, "/fixture au");
  await vi.waitFor(() => expect(loadCommandArguments).toHaveBeenCalledTimes(3));
  expect(announceForeground).not.toHaveBeenCalled();
});

it("lets virtual focus announce a replacement argument without duplicating it", async () => {
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  const active = editor.getAttribute("aria-activedescendant");
  vi.mocked(announceForeground).mockClear();
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "new", label: "New" }]);
  await input(editor, "/fixture n");
  await vi.waitFor(() => expect(document.body.textContent).toContain("New"));
  expect(editor.getAttribute("aria-activedescendant")).not.toBe(active);
  expect(announceForeground).not.toHaveBeenCalled();
});

it.each(["Tab", "Enter", "Ctrl+Q", "click"])(
  "confirms a queued argument selected with %s before applying it",
  async (action) => {
    let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
    vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
    const editor = await render();
    await input(editor, "/fixture o");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
    vi.mocked(loadCommandArguments).mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    await input(editor, "/fixture op");
    const option = document.querySelector<HTMLElement>('[role="option"]');
    expect(option?.getAttribute("aria-disabled")).toBeNull();
    expect(option?.closest('[role="listbox"]')?.getAttribute("aria-busy")).toBeNull();
    vi.mocked(announceForeground).mockClear();
    if (action === "click") await act(async () => option?.click());
    else if (action === "Ctrl+Q") await key(editor, "q", { ctrlKey: true });
    else await key(editor, action);
    expect(editor.value).toBe("/fixture op");
    expect(editor.getAttribute("aria-expanded")).toBe("true");
    expect(sendConversation).not.toHaveBeenCalled();
    expect(announceForeground).toHaveBeenCalledWith("Waiting for updated suggestions.");
    await act(async () => finish([{ value: "old", label: "Old" }]));
    expect(editor.value).toBe("/fixture old");
    expect(sendConversation).not.toHaveBeenCalled();
  },
);

it("does not apply a queued argument that is no longer offered", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture op");
  await key(editor, "Tab");
  await act(async () => finish([{ value: "open", label: "Open" }]));
  expect(editor.value).toBe("/fixture op");
  expect(announceForeground).toHaveBeenCalledWith("That suggestion is no longer available.");
  await key(editor, "Tab");
  expect(editor.value).toBe("/fixture open");
});

it("preserves the highlighted argument when refreshed results reorder", async () => {
  const first = { value: "authorize", label: "authorize" };
  const second = { value: "onboard", label: "onboard" };
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([first, second]);
  const editor = await render();
  await input(editor, "/fixture ");
  await vi.waitFor(() => expect(document.body.textContent).toContain("onboard"));
  await key(editor, "ArrowDown");
  const active = editor.getAttribute("aria-activedescendant");
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture o");
  await act(async () => finish([second, first]));
  expect(editor.getAttribute("aria-activedescendant")).toBe(active);
  await key(editor, "Tab");
  expect(editor.value).toBe("/fixture onboard");
});

it("closes retained arguments when the latest response has no suggestions", async () => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture none");
  await act(async () => finish([]));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(document.body.textContent).not.toContain("Old");
  expect(announceForeground).toHaveBeenCalledWith("No suggestions.");
  await key(editor, "Enter");
  expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "/fixture none" });
});

it.each(["Escape", "Send"])("allows %s while argument suggestions refresh", async (action) => {
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  let finishSend!: () => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture op");
  await key(editor, "Tab");
  if (action === "Escape") {
    await key(editor, "Escape");
  } else {
    vi.mocked(sendConversation).mockReturnValueOnce(
      new Promise((resolve) => (finishSend = resolve)),
    );
    const send = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Send",
    );
    if (!send) throw new Error("Missing Send button");
    await act(async () => send.click());
    expect(sendConversation).toHaveBeenCalledWith({ sessionId: "session", text: "/fixture op" });
  }
  await act(async () => finish([{ value: "old", label: "Old" }]));
  expect(editor.value).not.toBe("/fixture old");
  if (action === "Send") await act(async () => finishSend());
});

it("cancels a queued argument when the user types again", async () => {
  let finishOld!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  let finish!: (value: Awaited<ReturnType<typeof loadCommandArguments>>) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments)
    .mockReturnValueOnce(new Promise((resolve) => (finishOld = resolve)))
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await input(editor, "/fixture op");
  await key(editor, "Tab");
  await input(editor, "/fixture ope");
  await act(async () => finishOld([{ value: "old", label: "Old" }]));
  await act(async () => finish([{ value: "old", label: "Old" }]));
  expect(editor.value).toBe("/fixture ope");
});

it("clears retained arguments when their refresh fails", async () => {
  let fail!: (reason: Error) => void;
  vi.mocked(loadCommandArguments).mockResolvedValueOnce([{ value: "old", label: "Old" }]);
  const editor = await render();
  await input(editor, "/fixture o");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Old"));
  vi.mocked(loadCommandArguments).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  await input(editor, "/fixture op");
  await key(editor, "Tab");
  await act(async () => fail(new Error("Cannot load arguments")));
  expect(editor.getAttribute("aria-expanded")).not.toBe("true");
  expect(editor.value).toBe("/fixture op");
  expect(document.body.textContent).not.toContain("Old");
  expect(container.textContent).toContain("Cannot load suggestions: Cannot load arguments");
});
