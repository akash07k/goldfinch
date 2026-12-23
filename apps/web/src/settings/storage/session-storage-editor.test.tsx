// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { setRemoteMode } from "../../platform/http";
import { chooseSessionStorageFolder } from "../../platform/platform";
import { SessionStorageEditor } from "./session-storage-editor";

vi.mock("../../platform/platform", () => ({ chooseSessionStorageFolder: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  setRemoteMode(false);
  vi.clearAllMocks();
});

it("labels remote storage paths as backend paths and does not open a local picker", async () => {
  setRemoteMode(true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const change = vi.fn();
  try {
    await act(async () =>
      root.render(<SessionStorageEditor value="" onChange={change} disabled={false} />),
    );
    const textarea = container.querySelector<HTMLTextAreaElement>("#session-roots")!;
    expect(container.textContent).toContain("absolute backend folder path");
    const button = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Add session storage folder"),
    );
    expect(unavailable(button)).toBe(true);
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "/srv/sessions", textarea);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(change).toHaveBeenCalledWith("/srv/sessions");
    expect(chooseSessionStorageFolder).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
