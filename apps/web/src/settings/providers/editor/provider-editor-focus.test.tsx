// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { loadProviderEditor, sendProviderEdit } from "../provider-api";
import { ProviderEditor } from "./provider-editor";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../provider-api", () => ({ loadProviderEditor: vi.fn(), sendProviderEdit: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("moves focus from the enclosing dialog to the heading after a removal", async () => {
  vi.mocked(sendProviderEdit).mockResolvedValue(undefined);
  const state = {
    revision: "rev",
    config: { providers: { local: { name: "Local" } } },
    models: [],
    registeredProviders: ["local"],
  };
  vi.mocked(loadProviderEditor)
    .mockResolvedValueOnce(state)
    .mockResolvedValueOnce({ ...state, config: { providers: {} } });
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.tabIndex = -1;
  document.body.append(dialog);
  const root = createRoot(dialog);
  const button = (label: string) =>
    [...dialog.querySelectorAll("button")].find((item) => item.textContent === label)!;
  try {
    await act(async () =>
      root.render(
        <ProviderEditor
          provider="local"
          storedCredential={false}
          blocked={false}
          changed={() => {}}
          close={() => {}}
        />,
      ),
    );
    await act(async () => button("Remove provider definition").click());
    await act(async () => {
      button("Confirm removal").click();
      dialog.focus();
    });
    expect(document.activeElement?.textContent).toBe("Provider and model configuration");
  } finally {
    await act(async () => root.unmount());
    dialog.remove();
  }
});
