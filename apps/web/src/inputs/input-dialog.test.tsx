// @vitest-environment happy-dom
import { act, type ComponentProps, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../test-support/unavailable";
import { respondToInput } from "../conversation/conversation";
import { toastForeground } from "../feedback/foreground-toast";
import { InputDialog as ShippedInputDialog } from "./input-dialog";

vi.mock("../conversation/conversation", () => ({ respondToInput: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const handleLater = vi.fn();
function InputDialog(props: Omit<ComponentProps<typeof ShippedInputDialog>, "onHandleLater">) {
  return <ShippedInputDialog {...props} onHandleLater={handleLater} />;
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

async function render(element: ReactElement) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(element));
}

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Button not found: ${name}`);
  return found;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  vi.resetAllMocks();
});

it("sends a saved trust denial rather than cancelling the request", async () => {
  vi.mocked(respondToInput).mockResolvedValue();
  await render(
    <InputDialog
      connected
      request={{ id: "request", sessionId: "session", method: "project-trust", title: "Trust?" }}
    />,
  );
  expect(document.body.textContent).toContain("does not sandbox tools");
  await act(async () => button("Don't trust").click());
  expect(respondToInput).toHaveBeenCalledWith({
    id: "request",
    sessionId: "session",
    value: false,
  });
  expect(unavailable(button("Trust"))).toBe(true);
});

it("offers session-only and explicitly scoped parent trust", async () => {
  vi.mocked(respondToInput).mockResolvedValue();
  await render(
    <InputDialog
      connected
      request={{
        id: "request",
        sessionId: "session",
        method: "project-trust",
        title: "Trust?",
        parent: "C:\\projects",
      }}
    />,
  );
  expect(document.body.textContent).toContain("C:\\projects");
  expect(document.body.textContent).toContain("descendants");
  expect(button("Trust this session only")).toBeTruthy();
  expect(button("Don't trust this session only")).toBeTruthy();
  await act(async () => button("Trust parent folder").click());
  expect(respondToInput).toHaveBeenCalledWith({
    id: "request",
    sessionId: "session",
    value: "trust-parent",
  });
});

it.each([
  ["t", true],
  ["d", false],
  ["o", "trust-session"],
  ["e", "deny-session"],
  ["p", "trust-parent"],
] as const)("activates the Alt+%s trust decision", async (key, value) => {
  vi.mocked(respondToInput).mockResolvedValue();
  await render(
    <InputDialog
      connected
      request={{
        id: "request",
        sessionId: "session",
        method: "project-trust",
        title: "Trust?",
        parent: "C:\\projects",
      }}
    />,
  );
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error("Missing dialog");
  await act(async () =>
    dialog.dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, bubbles: true })),
  );
  expect(respondToInput).toHaveBeenCalledExactlyOnceWith({
    id: "request",
    sessionId: "session",
    value,
  });
});

it("handles later without answering and ignores modified or disabled trust shortcuts", async () => {
  await render(
    <InputDialog
      connected={false}
      request={{ id: "request", sessionId: "session", method: "project-trust", title: "Trust?" }}
    />,
  );
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!dialog) throw new Error("Missing dialog");
  for (const options of [{}, { ctrlKey: true }, { isComposing: true }, { shiftKey: true }]) {
    await act(async () =>
      dialog.dispatchEvent(
        new KeyboardEvent("keydown", { key: "t", altKey: true, bubbles: true, ...options }),
      ),
    );
  }
  expect(respondToInput).not.toHaveBeenCalled();
  await act(async () =>
    dialog.dispatchEvent(
      new KeyboardEvent("keydown", { key: "h", altKey: true, bubbles: true }),
    ),
  );
  expect(handleLater).toHaveBeenCalledOnce();
});

it("retains editor input after a failed response and retries it", async () => {
  vi.mocked(respondToInput)
    .mockRejectedValueOnce(new Error("Connection failed"))
    .mockResolvedValue();
  await render(
    <InputDialog
      connected
      request={{
        id: "request",
        sessionId: "session",
        method: "editor",
        title: "Edit",
        prefill: "Keep this",
      }}
    />,
  );
  const editor = document.querySelector("textarea");
  if (!editor) throw new Error("Editor not found");
  await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Edit"));
  expect(editor.value).toBe("Keep this");
  const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  if (!descriptor?.set) throw new Error("Textarea value setter not found");
  await act(async () => {
    descriptor.set?.call(editor, "Edited draft");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Submit").click());
  expect(document.body.textContent).toContain("Connection failed");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(toastForeground).toHaveBeenCalledWith("Connection failed", "error");
  expect(editor.value).toBe("Edited draft");
  await act(async () => button("Submit").click());
  expect(respondToInput).toHaveBeenLastCalledWith({
    id: "request",
    sessionId: "session",
    value: "Edited draft",
  });
});

it.each(["input", "editor", "select"] as const)(
  "locks a submitted %s response and retains it after failure",
  async (method) => {
    let fail!: (failure: Error) => void;
    vi.mocked(respondToInput).mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    const request =
      method === "select"
        ? { id: "request", sessionId: "session", method, title: "Choose", options: ["a", "b"] }
        : { id: "request", sessionId: "session", method, title: "Input" };
    await render(<InputDialog connected request={request} />);
    const field = document.querySelector<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >("#request-text, #request-option");
    if (!field) throw new Error("Missing response field");
    const prototype =
      field instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : field instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    await act(async () => {
      Reflect.set(prototype, "value", method === "select" ? "1" : "original", field);
      field.dispatchEvent(new Event(method === "select" ? "change" : "input", { bubbles: true }));
    });
    await act(async () => button(method === "select" ? "Select" : "Submit").click());
    if (field instanceof HTMLSelectElement) expect(unavailable(field)).toBe(true);
    else expect(field.readOnly).toBe(true);
    await act(async () => fail(new Error("Send failed")));
    expect(field.value).toBe(method === "select" ? "1" : "original");
    if (field instanceof HTMLSelectElement) expect(unavailable(field)).toBe(false);
    else expect(field.readOnly).toBe(false);
  },
);

it("does not submit an input during IME composition or keyCode 229", async () => {
  vi.mocked(respondToInput).mockResolvedValue();
  await render(
    <InputDialog
      connected
      request={{ id: "request", sessionId: "session", method: "input", title: "Input" }}
    />,
  );
  const field = document.querySelector<HTMLInputElement>("#request-text");
  if (!field) throw new Error("Missing input");
  for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
    await act(async () =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...options }),
      ),
    );
  }
  expect(respondToInput).not.toHaveBeenCalled();
  await act(async () =>
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(respondToInput).toHaveBeenCalledExactlyOnceWith({
    id: "request",
    sessionId: "session",
    value: "",
  });
});

it("returns the selected option, including an empty string option", async () => {
  vi.mocked(respondToInput).mockResolvedValue();
  await render(
    <InputDialog
      connected
      request={{
        id: "request",
        sessionId: "session",
        method: "select",
        title: "Choose",
        options: ["", "other"],
      }}
    />,
  );
  expect(unavailable(button("Select"))).toBe(true);
  const select = document.querySelector("select");
  if (!select) throw new Error("Select not found");
  await act(async () => {
    select.value = "0";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("Select").click());
  expect(respondToInput).toHaveBeenCalledWith({ id: "request", sessionId: "session", value: "" });
});

it("confirms a selected option before Escape cancels and reports a failed cancellation", async () => {
  let fail!: (reason: Error) => void;
  vi.mocked(respondToInput).mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  await render(
    <InputDialog
      connected
      request={{
        id: "request",
        sessionId: "session",
        method: "select",
        title: "Choose",
        options: ["first", "second"],
      }}
    />,
  );
  const select = document.querySelector("select");
  if (!select) throw new Error("Select not found");
  await act(async () => {
    select.focus();
    select.value = "1";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => button("Cancel").click());
  expect(respondToInput).not.toHaveBeenCalled();
  await act(async () => button("Cancel request").click());
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Cancel input request?");
  await act(async () => fail(new Error("Cancellation failed")));
  expect(document.body.textContent).toContain("Cancellation failed");
  expect(toastForeground).toHaveBeenCalledWith("Cancellation failed", "error");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Cancel input request?");
  await act(async () => button("Keep editing").click());
  expect(select.value).toBe("1");
});

it("handles an input later on Escape instead of cancelling it", async () => {
  await render(
    <InputDialog
      connected
      request={{ id: "request", sessionId: "session", method: "input", title: "Input" }}
    />,
  );
  await act(async () =>
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    ),
  );
  expect(handleLater).toHaveBeenCalledOnce();
  expect(respondToInput).not.toHaveBeenCalled();
});

it("protects edits to a prefilled extension editor", async () => {
  await render(
    <InputDialog
      connected
      request={{
        id: "request",
        sessionId: "session",
        method: "editor",
        title: "Edit",
        prefill: "original",
      }}
    />,
  );
  const editor = document.querySelector("textarea");
  if (!editor) throw new Error("Editor not found");
  await act(async () => {
    editor.focus();
    Reflect.set(HTMLTextAreaElement.prototype, "value", "edited", editor);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Cancel").click());
  expect(respondToInput).not.toHaveBeenCalled();
  await act(async () => button("Keep editing").click());
  expect(document.activeElement).toBe(editor);
  expect(editor.value).toBe("edited");
});

it("confirms the Cancel button before discarding an unfinished input", async () => {
  vi.mocked(respondToInput).mockResolvedValue();
  await render(
    <InputDialog
      connected
      request={{ id: "request", sessionId: "session", method: "input", title: "Input" }}
    />,
  );
  const input = document.querySelector<HTMLInputElement>("#request-text");
  if (!input) throw new Error("Input not found");
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", "unfinished", input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    button("Cancel").focus();
    button("Cancel").dispatchEvent(
      new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
    );
  });
  expect(respondToInput).not.toHaveBeenCalled();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Cancel input request?");
  expect(document.activeElement).toBe(button("Keep editing"));
  expect(
    button("Keep editing")
      .getAttribute("aria-describedby")
      ?.split(" ")
      .map((id) => document.getElementById(id)?.textContent),
  ).toEqual(["Cancel input request?", "Your unfinished answer will be discarded."]);
  await act(async () =>
    button("Keep editing").dispatchEvent(
      new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
    ),
  );
  expect(input.value).toBe("unfinished");
  expect(document.activeElement).toBe(button("Cancel"));
  await act(async () => button("Cancel").click());
  await act(async () => button("Cancel request").click());
  expect(respondToInput).toHaveBeenCalledExactlyOnceWith({
    id: "request",
    sessionId: "session",
    value: null,
  });
});

it("cancels unchanged input without a confirmation", async () => {
  vi.mocked(respondToInput).mockResolvedValue();
  await render(
    <InputDialog
      connected
      request={{ id: "request", sessionId: "session", method: "input", title: "Input" }}
    />,
  );
  await act(async () => button("Cancel").click());
  expect(respondToInput).toHaveBeenCalledExactlyOnceWith({
    id: "request",
    sessionId: "session",
    value: null,
  });
});

it("does not submit an expired request", async () => {
  await render(
    <InputDialog
      connected
      request={{
        id: "request",
        sessionId: "session",
        method: "input",
        title: "Input",
        expiresAt: Date.now() - 1,
      }}
    />,
  );
  await act(async () => button("Submit").click());
  expect(respondToInput).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("expired");
  expect(toastForeground).toHaveBeenCalledWith("This input request has expired.", "error");
});
