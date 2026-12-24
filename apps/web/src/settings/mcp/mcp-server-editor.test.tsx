// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../../feedback/foreground-announcement";
import { unavailable } from "../../test-support/unavailable";
import { McpServerEditor } from "./mcp-server-editor";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("edits enabled and tool exposure without dropping server fields", async () => {
  function Fixture() {
    const [text, setText] = useState('{"command":"run","unknown":{"keep":true}}');
    return (
      <McpServerEditor
        name="example"
        text={text}
        isNew={false}
        disabled={false}
        onName={() => {}}
        onText={setText}
      />
    );
  }
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<Fixture />));
    const select = element.querySelector<HTMLSelectElement>("#mcp-server-enabled")!;
    await act(async () => {
      select.value = "disabled";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const name = element.querySelector<HTMLInputElement>("#mcp-tool-name")!;
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "original-tool", name);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const exposure = element.querySelector<HTMLSelectElement>("#mcp-tool-exposure")!;
    await act(async () => {
      exposure.value = "hidden";
      exposure.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => element.querySelector("button")!.click());
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
      "Tool exposure for original-tool updated in the draft.",
    );
    const text = element.querySelector<HTMLTextAreaElement>("#mcp-server-json")!.value;
    expect(JSON.parse(text)).toEqual({
      command: "run",
      unknown: { keep: true },
      enabled: false,
      toolExposure: { "original-tool": "hidden" },
    });
    expect(element.textContent).toContain("not a normalized registered tool name");
    await act(async () => {
      exposure.value = "default";
      exposure.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => element.querySelector("button")!.click());
    expect(announceForeground).toHaveBeenLastCalledWith(
      "Tool exposure override for original-tool cleared in the draft.",
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("offers codemode once but still shows a configured alias", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <McpServerEditor
          name=""
          text={'{"exposure":"codemode-deferred"}'}
          isNew={true}
          disabled={false}
          onName={() => {}}
          onText={() => {}}
        />,
      ),
    );
    expect(element.querySelector<HTMLSelectElement>("#mcp-server-exposure")?.value).toBe(
      "codemode-deferred",
    );
    const offered = element.querySelectorAll('#mcp-tool-exposure option[value^="codemode"]');
    expect(offered).toHaveLength(1);
    const help = element.querySelector("#mcp-server-name")?.getAttribute("aria-describedby");
    expect(help && element.querySelector(`#${help}`)?.textContent).toBe(
      "Use only letters, digits, _ and -.",
    );
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("reports malformed JSON and disables structured controls", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <McpServerEditor
          name="example"
          text="invalid"
          isNew={false}
          disabled={false}
          onName={() => {}}
          onText={() => {}}
        />,
      ),
    );
    expect(element.querySelector("#mcp-server-json")?.getAttribute("aria-invalid")).toBe("true");
    expect(element.textContent).toContain("Server configuration must be valid JSON.");
    expect(unavailable(element.querySelector<HTMLSelectElement>("#mcp-server-enabled"))).toBe(true);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("identifies invalid structured values instead of displaying defaults", async () => {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(
        <McpServerEditor
          name="example"
          text={'{"enabled":"yes","exposure":"unknown","toolExposure":[]}'}
          isNew={false}
          disabled={false}
          onName={() => {}}
          onText={() => {}}
        />,
      ),
    );
    expect(element.querySelector<HTMLSelectElement>("#mcp-server-enabled")?.value).toBe("invalid");
    expect(element.querySelector<HTMLSelectElement>("#mcp-server-exposure")?.value).toBe("invalid");
    expect(element.textContent).toContain("Tool exposure must be a JSON object.");
    expect(unavailable(element.querySelector<HTMLButtonElement>("button"))).toBe(true);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
