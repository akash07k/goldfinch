// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { toastForeground } from "../../../feedback/foreground-toast";
import { HttpError } from "../../../platform/http";
import { discoverProviderModels, loadProviderEditor, sendProviderEdit } from "../provider-api";
import { ProviderEditor } from "./provider-editor";
import { ProviderEditorModels } from "./provider-editor-models";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../provider-api", () => ({
  discoverProviderModels: vi.fn(),
  loadProviderEditor: vi.fn(),
  sendProviderEdit: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps the discovered models after adding one of them", async () => {
  const provider = { baseUrl: "http://localhost:1234" };
  vi.mocked(loadProviderEditor)
    .mockResolvedValueOnce({
      revision: "rev",
      config: { providers: { local: provider } },
      models: [],
      registeredProviders: ["local"],
    })
    .mockResolvedValue({
      revision: "rev2",
      config: { providers: { local: { ...provider, models: [{ id: "one", name: "One" }] } } },
      models: [],
      registeredProviders: ["local"],
    });
  vi.mocked(sendProviderEdit).mockResolvedValue(undefined);
  vi.mocked(discoverProviderModels).mockResolvedValueOnce({
    models: [
      { id: "one", name: "One" },
      { id: "two", name: "Two" },
    ],
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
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
    const discover = [...element.querySelectorAll("button")].find(
      (button) => button.textContent === "Discover models",
    );
    await act(async () => discover?.click());
    const add = () =>
      element.querySelector<HTMLButtonElement>('[aria-label="Add discovered model one"]');
    await act(async () => add()?.click());
    expect(add()).toBeNull();
    await act(async () =>
      element
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(sendProviderEdit).toHaveBeenCalledOnce();
    expect(sendProviderEdit).toHaveBeenCalledWith(
      expect.objectContaining({ model: "one", fields: { name: "One" } }),
    );
    expect(element.textContent).toContain("One (one)");
    expect(element.textContent).toContain("Two (two)");
    expect(add()).toBeNull();
    expect(element.textContent).toContain("Already added.");
    expect(discoverProviderModels).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    element.remove();
    vi.clearAllMocks();
  }
});

it("discloses discovery before sending and never saves returned models automatically", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const edit = vi.fn();
  vi.mocked(discoverProviderModels).mockResolvedValueOnce({ models: [{ id: "one", name: "One" }] });
  try {
    await act(async () =>
      root.render(
        <ProviderEditorModels
          state={{
            revision: "rev",
            config: { providers: {} },
            models: [],
            registeredProviders: [],
          }}
          provider="local"
          definition={{
            baseUrl: "http://localhost:1234",
            models: [
              { id: "custom" },
              { type: "classifier", id: "custom" },
              { type: "image", id: "shared" },
              { type: "classifier", id: "shared" },
            ],
            modelOverrides: { managed: {} },
          }}
          busy={false}
          edit={edit}
          remove={() => {}}
        />,
      ),
    );
    expect(discoverProviderModels).not.toHaveBeenCalled();
    expect(element.textContent).toContain("sends the resolved credential and headers");
    const discover = [...element.querySelectorAll("button")].find(
      (button) => button.textContent === "Discover models",
    );
    if (!discover) throw new Error("Missing discovery button");
    await act(async () => discover.click());
    expect(discoverProviderModels).toHaveBeenCalledWith({ revision: "rev", provider: "local" });
    expect(edit).not.toHaveBeenCalled();
    expect(element.textContent).toContain("One (one)");
    const models = element.querySelector('[aria-label="Provider models"]');
    if (!models) throw new Error("Missing provider models");
    expect(models.querySelectorAll("section[aria-label]")).toHaveLength(0);
    expect([...models.querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual([
      "Discovered models",
      "Custom model definitions",
      "Saved model overrides",
    ]);
    expect(element.querySelectorAll('[aria-label="Edit custom model custom"]')).toHaveLength(1);
    expect(element.textContent).toContain("custom (classifier); edit this entry in models.json.");
    expect(element.querySelectorAll('[aria-label="Remove custom model shared"]')).toHaveLength(1);
    expect(element.textContent).toContain("shared (classifier); edit this entry in models.json.");
    const add = element.querySelector<HTMLButtonElement>('[aria-label="Add discovered model one"]');
    if (!add) throw new Error("Missing add action");
    await act(async () => add.click());
    expect(edit).toHaveBeenCalledWith("custom", "one", undefined, "One");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("keeps manual entry available when discovery fails", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const edit = vi.fn();
  vi.mocked(discoverProviderModels).mockRejectedValueOnce(
    new HttpError("Discovery failed. Add models manually.", 409, "provider-discovery-failed"),
  );
  try {
    await act(async () =>
      root.render(
        <ProviderEditorModels
          state={{
            revision: "rev",
            config: { providers: {} },
            models: [],
            registeredProviders: [],
          }}
          provider="local"
          definition={{ baseUrl: "http://localhost:1234" }}
          busy={false}
          edit={edit}
          remove={() => {}}
        />,
      ),
    );
    const buttons = [...element.querySelectorAll("button")];
    const discover = buttons.find((button) => button.textContent === "Discover models");
    const manual = buttons.find((button) => button.textContent === "Add model manually");
    if (!discover || !manual) throw new Error("Missing model actions");
    await act(async () => discover.click());
    expect(element.textContent).toContain("Discovery failed. Add models manually.");
    expect(toastForeground).toHaveBeenCalledWith("Discovery failed. Add models manually.", "error");
    await act(async () => manual.click());
    expect(edit).toHaveBeenCalledWith("custom", "");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
