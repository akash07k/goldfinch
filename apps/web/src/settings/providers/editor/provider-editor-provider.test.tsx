// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { ProviderEditorProvider } from "./provider-editor-provider";
import { announceForeground } from "../../../feedback/foreground-announcement";

vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("masks sensitive values and submits only changed provider fields", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const save = vi.fn(async () => false);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    await act(async () =>
      root.render(
        <ProviderEditorProvider
          revision="revision"
          initialId="local"
          definition={{
            name: "Old",
            apiKey: "fixture-key",
            headers: { "X-Test": "fixture-value" },
          }}
          registeredProviders={["local"]}
          busy={false}
          saving={false}
          save={save}
          cancel={() => {}}
        />,
      ),
    );
    const id = element.querySelector<HTMLInputElement>("#provider-editor-id");
    const key = element.querySelector<HTMLInputElement>("#provider-editor-key");
    const headers = element.querySelector<HTMLInputElement>("#provider-editor-headers");
    const show = element.querySelector<HTMLInputElement>("#provider-editor-show-secrets");
    const name = element.querySelector<HTMLInputElement>("#provider-editor-name");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!id || !key || !headers || !show || !name || !descriptor?.set)
      throw new Error("Missing fields");
    expect(document.activeElement).toBe(name);
    expect(id.readOnly).toBe(true);
    expect(key.type).toBe("password");
    expect(headers.type).toBe("password");
    await act(async () => show.click());
    expect(key.type).toBe("text");
    expect(element.querySelector<HTMLTextAreaElement>("#provider-editor-headers")?.value).toContain(
      "fixture-value",
    );
    await act(async () => {
      descriptor.set!.call(name, "New");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      element
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(save).toHaveBeenCalledWith({
      type: "save-provider",
      revision: "revision",
      provider: "local",
      create: false,
      collisionConfirmed: false,
      fields: { name: "New" },
    });
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    element.remove();
  }
});

it("requires confirmation before sharing a registered provider identity", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const save = vi.fn(async () => false);
  try {
    await act(async () =>
      root.render(
        <ProviderEditorProvider
          revision="rev"
          initialId="managed"
          registeredProviders={["managed"]}
          busy={false}
          saving={false}
          save={save}
          cancel={() => {}}
        />,
      ),
    );
    const form = element.querySelector("form");
    const confirm = element.querySelector<HTMLInputElement>("#provider-editor-confirm");
    if (!form || !confirm) throw new Error("Missing collision confirmation");
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(save).not.toHaveBeenCalled();
    expect(element.textContent).toContain("shares an existing provider identity");
    expect(document.activeElement).toBe(confirm);
    expect(confirm.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(confirm.getAttribute("aria-describedby")!)?.textContent,
    ).toContain("Confirm the shared provider identity.");
    await act(async () => confirm.click());
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ collisionConfirmed: true }));
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("focuses and associates invalid headers while keeping secrets masked", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const save = vi.fn(async () => false);
  try {
    await act(async () =>
      root.render(
        <ProviderEditorProvider
          revision="rev"
          initialId="local"
          registeredProviders={[]}
          busy={false}
          saving={false}
          save={save}
          cancel={() => {}}
        />,
      ),
    );
    const headers = element.querySelector<HTMLInputElement>("#provider-editor-headers")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    await act(async () => {
      descriptor.set!.call(headers, "{invalid");
      headers.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => element.querySelector("form")!.requestSubmit());
    expect(save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(headers);
    expect(headers.type).toBe("password");
    expect(headers.getAttribute("aria-invalid")).toBe("true");
    expect(
      document.getElementById(headers.getAttribute("aria-describedby")!)?.textContent,
    ).toContain("Headers must be a JSON object");
    expect(announceForeground).not.toHaveBeenCalled();
    await act(async () => element.querySelector("form")!.requestSubmit());
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("Headers must be a JSON object"),
    );
    expect(
      element.querySelector("#provider-editor-url")?.getAttribute("aria-describedby"),
    ).toContain("provider-editor-url-description");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
