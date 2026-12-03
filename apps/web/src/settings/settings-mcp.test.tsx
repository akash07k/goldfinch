// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { defaultSettings } from "contracts";
import { SettingsDialog } from "./settings-dialog";
import { loadMcpConfig } from "./mcp/mcp-api";

vi.mock("./settings-api", () => ({ loadSoundThemes: vi.fn().mockResolvedValue(["Ocean"]) }));
vi.mock("./providers/provider-api", () => ({
  loadProviderSetup: vi.fn().mockResolvedValue({ providers: [], flow: null }),
  sendProviderAction: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./system-prompts/system-prompt-api", () => ({
  loadSystemPrompt: vi.fn(),
  changeSystemPrompt: vi.fn(),
}));
vi.mock("./providers/defaults/provider-defaults-api", () => ({
  loadProviderDefaults: vi.fn(),
  saveProviderDefaults: vi.fn(),
}));
vi.mock("./mcp/mcp-api", () => ({
  loadMcpConfig: vi.fn(),
  saveMcpConfig: vi.fn(),
  runMcpAction: vi.fn(),
}));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../platform/platform", () => ({
  chooseSessionStorageFolder: vi.fn(),
  hasDesktop: () => false,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("opens MCP configuration from Settings without a conversation", async () => {
  vi.mocked(loadMcpConfig).mockResolvedValue({
    target: { scope: "global" },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "one", project: null },
    personal: {},
    project: null,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const button = (name: string) => {
    const found = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === name,
    );
    if (!found) throw new Error(`Missing button: ${name}`);
    return found;
  };
  try {
    await act(async () =>
      root.render(
        <SettingsDialog
          settings={defaultSettings}
          available
          desktopAvailable
          actions={{
            accessibility: vi.fn(),
            composer: vi.fn(),
            storage: vi.fn(),
            logging: vi.fn(),
          }}
          openFile={vi.fn()}
        />,
      ),
    );
    await act(async () => button("Settings").click());
    await act(async () => button("Manage MCP servers").click());
    expect(loadMcpConfig).toHaveBeenCalledWith({ scope: "global" });
    expect(document.body.textContent).toContain("No server entries in this scope.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
