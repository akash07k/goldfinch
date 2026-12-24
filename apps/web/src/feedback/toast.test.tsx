// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { Toaster } from "../components/ui/toast";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../components/ui/dialog";
import { notificationDelivery } from "../notifications/notification-client";
import { toastForeground } from "./foreground-toast";
import { toastFrontend } from "./frontend-toast";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("records frontend feedback without recording presentation of backend notices", () => {
  const record = vi.spyOn(notificationDelivery, "record").mockImplementation(() => {});
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  try {
    toastForeground("Backend notice", "info");
    toastFrontend("Message copied.", "success");
    expect(record).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledWith({
      source: "frontend",
      kind: "success",
      message: "Message copied.",
    });
  } finally {
    record.mockRestore();
    focused.mockRestore();
  }
});

it("keeps focus on the action and makes the Toast reachable by keyboard", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <Toaster>
        <button type="button">Action</button>
      </Toaster>,
    ),
  );
  const button = container.querySelector("button");
  if (!button) throw new Error("Missing action");
  button.focus();
  await act(async () => toastForeground("Saved.", "success"));
  const viewport = document.querySelector<HTMLElement>('[data-slot="toast-viewport"]');
  expect(viewport?.getAttribute("aria-live")).toBe("polite");
  expect(viewport?.getAttribute("aria-label")).toBe("Toast messages");
  expect(viewport?.textContent).toContain("Saved.");
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.activeElement).toBe(button);
  const enter = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true });
  await act(async () => button.dispatchEvent(enter));
  expect(enter.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(viewport);
  const shortcut = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true });
  await act(async () => viewport?.dispatchEvent(shortcut));
  expect(shortcut.defaultPrevented).toBe(true);
  await act(async () =>
    viewport?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
    ),
  );
  expect(document.activeElement).toBe(button);
  await act(async () => root.unmount());
  container.remove();
  focused.mockRestore();
});

it("keeps several Toasts that arrive together announceable", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Toaster />));
    await act(async () => {
      for (let index = 1; index <= 5; index++) toastForeground(`Warning ${index}.`, "warning");
    });
    const viewport = document.querySelector<HTMLElement>('[data-slot="toast-viewport"]')!;
    expect(viewport.querySelectorAll('[data-slot="toast"]')).toHaveLength(5);
    expect(viewport.querySelector("[inert]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
  }
});

it("keeps an error Toast accessible while a dialog is open", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toaster>
          <Dialog>
            <DialogTrigger>Open</DialogTrigger>
            <DialogContent>
              <DialogTitle>Example</DialogTitle>
              <button type="button">Action</button>
            </DialogContent>
          </Dialog>
        </Toaster>,
      ),
    );
    await act(async () => container.querySelector("button")!.click());
    const action = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Action",
    )!;
    action.focus();
    await act(async () => toastForeground("Action failed.", "error"));
    const viewport = document.querySelector<HTMLElement>('[data-slot="toast-viewport"]')!;
    expect(viewport.textContent).toContain("Action failed.");
    expect(viewport.closest('[aria-hidden="true"], [inert]')).toBeNull();
    const alert = document.querySelectorAll('[role="alert"]');
    expect(alert).toHaveLength(1);
    expect(alert[0]?.textContent).toContain("Action failed.");
    expect(alert[0]?.closest('[aria-hidden="true"], [inert]')).toBeNull();
    const enter = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true });
    await act(async () => action.dispatchEvent(enter));
    expect(document.activeElement).toBe(viewport);
    expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0);
    expect(viewport.querySelector('[role="alertdialog"]')?.getAttribute("aria-hidden")).not.toBe(
      "true",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
  }
});

it("keeps a later error announceable when an error Toast is showing as a dialog opens", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <Toaster>
          <Dialog>
            <DialogTrigger>Open</DialogTrigger>
            <DialogContent>
              <DialogTitle>Example</DialogTitle>
            </DialogContent>
          </Dialog>
        </Toaster>,
      ),
    );
    await act(async () => toastForeground("First failure.", "error"));
    await act(async () => container.querySelector("button")!.click());
    await act(async () => toastForeground("Second failure.", "error"));
    const second = [...document.querySelectorAll('[role="alert"]')].find((item) =>
      item.textContent?.includes("Second failure."),
    )!;
    expect(second.closest('[aria-hidden="true"], [inert]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
  }
});

it("does not create foreground Toasts while unfocused", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<Toaster />));
  await act(async () => toastForeground("Not foreground.", "info"));
  expect(document.body.textContent).not.toContain("Not foreground.");
  await act(async () => root.unmount());
  container.remove();
  focused.mockRestore();
});

it("does not create foreground Toasts while hidden", async () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<Toaster />));
  await act(async () => toastForeground("Hidden.", "info"));
  expect(document.body.textContent).not.toContain("Hidden.");
  await act(async () => root.unmount());
  container.remove();
  visibility.mockRestore();
  focused.mockRestore();
});
