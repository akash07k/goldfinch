// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderEditorAction } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { ProviderEditorModel } from "./provider-editor-model";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("preserves inherited values and applies only edited sampling parameters", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const save = vi.fn(async () => false);
  try {
    await act(async () =>
      root.render(
        <ProviderEditorModel
          revision="rev"
          provider="local"
          initialId="example"
          target="override"
          definition={{ samplingParams: { temperature: 0.3, top_k: 25, other: true } }}
          knownModels={["example"]}
          busy={false}
          saving={false}
          save={save}
          cancel={() => {}}
        />,
      ),
    );
    const reasoning = element.querySelector<HTMLSelectElement>("#model-editor-reasoning");
    const temperature = element.querySelector<HTMLInputElement>("#model-temperature");
    const topK = element.querySelector<HTMLInputElement>("#model-top-k");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!reasoning || !temperature || !topK || !descriptor?.set)
      throw new Error("Missing model fields");
    expect(reasoning.value).toBe("default");
    expect(element.textContent).toContain("input capabilities are inherited");
    expect(element.querySelector("#model-editor-text")).toBeNull();
    await act(async () => {
      descriptor.set!.call(temperature, "0.8");
      temperature.dispatchEvent(new Event("input", { bubbles: true }));
      descriptor.set!.call(topK, "");
      topK.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      element
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(save).toHaveBeenCalledWith({
      type: "save-model",
      revision: "rev",
      provider: "local",
      model: "example",
      target: "override",
      create: false,
      collisionConfirmed: false,
      fields: {},
      sampling: { set: { temperature: 0.8 }, remove: ["top_k"] },
    });
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("retains the draft when additional parameters are invalid", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const save = vi.fn(async () => false);
  try {
    await act(async () =>
      root.render(
        <ProviderEditorModel
          revision="rev"
          provider="local"
          initialId="example"
          target="custom"
          knownModels={[]}
          busy={false}
          saving={false}
          save={save}
          cancel={() => {}}
        />,
      ),
    );
    const extra = element.querySelector<HTMLTextAreaElement>("#model-extra-sampling");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!extra || !descriptor?.set) throw new Error("Missing sampling fields");
    expect(document.getElementById(extra.getAttribute("aria-describedby")!)?.textContent).toContain(
      "overwrite request fields",
    );
    await act(async () => {
      descriptor.set!.call(extra, "{invalid");
      extra.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () =>
      element
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(save).not.toHaveBeenCalled();
    expect(element.textContent).toContain("Additional parameters must be a JSON object.");
    expect(extra.value).toBe("{invalid");
    expect(document.activeElement).toBe(extra);
    expect(extra.getAttribute("aria-invalid")).toBe("true");
    const descriptions = extra.getAttribute("aria-describedby")!.split(" ");
    expect(descriptions.map((id) => document.getElementById(id)?.textContent).join(" ")).toContain(
      "Additional parameters must be a JSON object.",
    );
    await act(async () => {
      descriptor.set!.call(extra, "{}");
      extra.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(extra.hasAttribute("aria-invalid")).toBe(false);
    expect(extra.getAttribute("aria-describedby")).toBe("model-extra-sampling-warning");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it.each([
  ["model-editor-context", "0"],
  ["model-editor-max", "0"],
  ["model-temperature", "bad"],
  ["model-top-p", "bad"],
  ["model-top-k", "1.5"],
])("focuses and associates an invalid %s", async (id, value) => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const save = vi.fn(async () => false);
  try {
    await act(async () =>
      root.render(
        <ProviderEditorModel
          revision="rev"
          provider="local"
          initialId="example"
          target="custom"
          knownModels={[]}
          busy={false}
          saving={false}
          save={save}
          cancel={() => {}}
        />,
      ),
    );
    const input = element.querySelector<HTMLInputElement>(`#${id}`)!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    await act(async () => {
      descriptor.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => element.querySelector("form")!.requestSubmit());
    expect(save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(input.getAttribute("aria-describedby")!.split(" ").at(-1)!)
        ?.textContent,
    ).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("preserves arbitrary additional parameter names", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const save = vi.fn(
    async (_action: Extract<ProviderEditorAction, { type: "save-model" }>) => false,
  );
  try {
    await act(async () =>
      root.render(
        <ProviderEditorModel
          revision="rev"
          provider="local"
          initialId="example"
          target="custom"
          knownModels={[]}
          busy={false}
          saving={false}
          save={save}
          cancel={() => {}}
        />,
      ),
    );
    const extra = element.querySelector<HTMLTextAreaElement>("#model-extra-sampling");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
    if (!extra || !descriptor?.set) throw new Error("Missing sampling fields");
    await act(async () => {
      descriptor.set!.call(extra, '{"__proto__":{},"constructor":"value"}');
      extra.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      element
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    const action = save.mock.calls[0]?.[0];
    expect(JSON.stringify(action?.sampling.set)).toBe('{"__proto__":{},"constructor":"value"}');
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("requires confirmation for an existing model ID", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const save = vi.fn(async () => false);
  try {
    await act(async () =>
      root.render(
        <ProviderEditorModel
          revision="rev"
          provider="local"
          initialId="example"
          target="custom"
          knownModels={["example"]}
          busy={false}
          saving={false}
          save={save}
          cancel={() => {}}
        />,
      ),
    );
    const form = element.querySelector("form");
    const confirmation = element.querySelector<HTMLInputElement>("#model-editor-confirm");
    if (!form || !confirmation) throw new Error("Missing model collision confirmation");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(save).not.toHaveBeenCalled();
    await act(async () => confirmation.click());
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ collisionConfirmed: true }));
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
