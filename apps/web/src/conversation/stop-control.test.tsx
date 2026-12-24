// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { stopConversation } from "./conversation";
import { StopControl } from "./stop-control";
import { toastForeground } from "../feedback/foreground-toast";

vi.mock("./conversation", () => ({ stopConversation: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const working = {
  sessionId: "session",
  cwd: "C:\\project",
  status: "ready" as const,
  idle: false,
  inputs: [],
  diagnostics: [],
  entries: [],
};

afterEach(() => {
  document.body.replaceChildren();
  vi.resetAllMocks();
});

async function setup() {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = (idle: boolean) =>
    act(async () => root.render(<StopControl connected session={{ ...working, idle }} />));
  const stop = () => act(async () => document.querySelector("button")!.click());
  await render(false);
  return { root, render, stop };
}

it("clears a Stop failure once the work ends", async () => {
  vi.mocked(stopConversation).mockRejectedValueOnce(new Error("Stop failed"));
  const { root, render, stop } = await setup();
  await stop();
  expect(document.body.textContent).toContain("Cannot stop: Stop failed");
  await render(true);
  expect(document.body.textContent).not.toContain("Cannot stop: Stop failed");
  await act(async () => root.unmount());
});

it("says a generic Stop failure only once", async () => {
  vi.mocked(stopConversation).mockRejectedValueOnce(new Error("Cannot stop the conversation"));
  const { root, stop } = await setup();
  await stop();
  expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
    "Cannot stop the conversation. Try again.",
    "error",
  );
  expect(document.body.textContent).not.toContain("Cannot stop: Cannot stop");
  await act(async () => root.unmount());
});

it("ignores a Stop failure that arrives after the work ends", async () => {
  let reject!: (failure: Error) => void;
  vi.mocked(stopConversation).mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  const { root, render, stop } = await setup();
  await stop();
  await render(true);
  await act(async () => reject(new Error("Stop failed")));
  expect(document.body.textContent).not.toContain("Cannot stop: Stop failed");
  expect(toastForeground).not.toHaveBeenCalled();
  await act(async () => root.unmount());
});
