// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { loadMcpConfig, runMcpAction, saveMcpConfig } from "./mcp-api";
import { McpManagerDialog } from "./mcp-manager-dialog";
import { announceForeground } from "../../feedback/foreground-announcement";

vi.mock("./mcp-api", () => ({
  loadMcpConfig: vi.fn(),
  saveMcpConfig: vi.fn(),
  runMcpAction: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => vi.resetAllMocks());

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

it("edits global servers without a session and preserves a draft on close", async () => {
  vi.mocked(loadMcpConfig).mockResolvedValue({
    target: { scope: "global" },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "one", project: null },
    personal: { mcpServers: { server: { command: "program", extra: true } } },
    project: null,
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () => root.render(<McpManagerDialog available desktopAvailable />));
    await act(async () => button("Manage MCP servers").click());
    expect(loadMcpConfig).toHaveBeenCalledWith({ scope: "global" });
    expect(document.body.textContent).toContain("external change");
    button("Edit server").focus();
    await act(async () => button("Edit server").click());
    expect(document.activeElement?.textContent).toBe("Editing server");
    const text = document.querySelector<HTMLTextAreaElement>("#mcp-server-json")!;
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", '{"command":"new","extra":true}', text);
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Close MCP manager").click());
    expect(document.activeElement).toBe(button("Keep editing"));
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "c", altKey: true, bubbles: true, cancelable: true }),
      ),
    );
    expect(document.body.textContent).not.toContain("Discard the MCP draft?");
    expect(text.value).toBe('{"command":"new","extra":true}');
    await act(async () => button("Save server").click());
    expect(saveMcpConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        changes: [
          { action: "set", server: "server", path: [], value: { command: "new", extra: true } },
        ],
      }),
    );
    expect(document.body.textContent).toContain("Reload each affected conversation");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("returns focus to the opener when the server editor closes", async () => {
  vi.mocked(loadMcpConfig).mockResolvedValue({
    target: { scope: "global" },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "one", project: null },
    personal: { mcpServers: { server: { command: "program" } } },
    project: null,
  });
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const press = async (name: string) => {
    button(name).focus();
    await act(async () => button(name).click());
  };
  try {
    await act(async () => root.render(<McpManagerDialog available desktopAvailable />));
    await press("Manage MCP servers");
    await press("Edit server");
    await press("Close server editor");
    expect(document.activeElement).toBe(button("Edit server"));
    await press("Edit server");
    await press("Save server");
    expect(document.activeElement).toBe(button("Edit server"));
    await press("Add HTTP server");
    await press("Close server editor");
    await press("Discard draft");
    expect(document.activeElement).toBe(button("Add HTTP server"));
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("disables project writes without trust and runs status only for the selected session", async () => {
  vi.mocked(loadMcpConfig).mockImplementation(async (target) => ({
    target,
    personalPath: "personal",
    projectPath: "project",
    projectTrusted: false,
    revisions: { personal: "one", project: null },
    personal: {},
    project: null,
  }));
  vi.mocked(runMcpAction).mockResolvedValue({
    sessionId: "session-a",
    notices: [{ level: "info", message: "No active servers" }],
    tools: [],
  });

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(<McpManagerDialog sessionId="session-a" available desktopAvailable />),
    );
    await act(async () => button("Manage MCP servers").click());
    const scope = document.querySelector<HTMLSelectElement>("#mcp-config-scope")!;
    await act(async () => {
      scope.value = "selected";
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(announceForeground).toHaveBeenLastCalledWith("MCP configuration loaded.");
    expect(document.body.textContent).toContain("Trust this project before editing");
    expect(unavailable(button("Add stdio server"))).toBe(true);
    await act(async () => button("Refresh MCP status").click());
    expect(runMcpAction).toHaveBeenCalledWith({ action: "status", sessionId: "session-a" });
    expect(document.body.textContent).toContain("No active servers");
    expect(saveMcpConfig).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("keeps the scope selector usable while loading", async () => {
  const load = async (target: Parameters<typeof loadMcpConfig>[0]) => ({
    target,
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "one", project: null },
    personal: {},
    project: null,
  });
  vi.mocked(loadMcpConfig).mockImplementationOnce(load);
  vi.mocked(loadMcpConfig).mockImplementation(() => new Promise(() => {}));
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  try {
    await act(async () =>
      root.render(<McpManagerDialog sessionId="session-a" available desktopAvailable />),
    );
    await act(async () => button("Manage MCP servers").click());
    const scope = document.querySelector<HTMLSelectElement>("#mcp-config-scope")!;
    await act(async () => {
      scope.value = "selected";
      scope.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(unavailable(scope)).toBe(false);
    expect(scope.value).toBe("selected");
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("focuses and associates invalid new server names while preserving the draft", async () => {
  vi.mocked(loadMcpConfig).mockResolvedValue({
    target: { scope: "global" },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "one", project: null },
    personal: { mcpServers: { server: { command: "program" } } },
    project: null,
  });
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  try {
    await act(async () => root.render(<McpManagerDialog available desktopAvailable />));
    await act(async () => button("Manage MCP servers").click());
    button("Add stdio server").focus();
    await act(async () => button("Add stdio server").click());
    const name = document.querySelector<HTMLInputElement>("#mcp-server-name")!;
    expect(document.activeElement).toBe(name);
    const config = document.querySelector<HTMLTextAreaElement>("#mcp-server-json")!;
    const value = config.value;
    await act(async () => button("Save server").click());
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute("aria-invalid")).toBe("true");
    const errorId = name.getAttribute("aria-describedby");
    expect(errorId && document.getElementById(errorId)?.textContent).toBe("Enter a server name.");
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "server", name);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save server").click());
    expect(document.activeElement).toBe(name);
    expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toContain(
      "already exists",
    );
    expect(config.value).toBe(value);
    expect(saveMcpConfig).not.toHaveBeenCalled();
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "my server", name);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Save server").click());
    expect(document.activeElement).toBe(name);
    expect(document.getElementById(name.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Use only letters, digits, _ and - in the server name.",
    );
    expect(saveMcpConfig).not.toHaveBeenCalled();
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "new", name);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(name.hasAttribute("aria-invalid")).toBe(false);
    expect(document.body.textContent).not.toContain("already exists");
    await act(async () => {
      Reflect.set(HTMLTextAreaElement.prototype, "value", "{", config);
      config.dispatchEvent(new Event("input", { bubbles: true }));
    });
    button("Save server").focus();
    await act(async () => button("Save server").click());
    expect(document.activeElement).toBe(config);
    expect(saveMcpConfig).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});

it("clears tool fields between servers and keeps focus after discarding to reload", async () => {
  vi.mocked(loadMcpConfig).mockResolvedValue({
    target: { scope: "global" },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "one", project: null },
    personal: { mcpServers: { first: { command: "a" }, second: { command: "b" } } },
    project: null,
  });
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  const press = async (name: string) => {
    button(name).focus();
    await act(async () => button(name).click());
  };
  const input = async (selector: string, value: string) => {
    const field = document.querySelector<HTMLInputElement>(selector)!;
    const prototype = Object.getPrototypeOf(field) as object;
    await act(async () => {
      Reflect.set(prototype, "value", value, field);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    await act(async () => root.render(<McpManagerDialog available desktopAvailable />));
    await press("Manage MCP servers");
    await press("Edit first");
    await input("#mcp-tool-name", "search");
    await press("Edit second");
    expect(document.querySelector<HTMLInputElement>("#mcp-tool-name")!.value).toBe("");
    await input("#mcp-server-json", '{"command":"changed"}');
    await press("Reload MCP configuration");
    await press("Discard draft");
    expect(document.activeElement).toBe(button("Reload MCP configuration"));
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
