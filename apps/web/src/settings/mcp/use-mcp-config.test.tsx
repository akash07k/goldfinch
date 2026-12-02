// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { HttpError, setRemoteMode } from "../../platform/http";
import { startBackendSwitch } from "../../platform/quit-draft";
import { loadMcpConfig, saveMcpConfig } from "./mcp-api";
import { useMcpConfig } from "./use-mcp-config";

vi.mock("./mcp-api", () => ({ loadMcpConfig: vi.fn(), saveMcpConfig: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  vi.resetAllMocks();
  setRemoteMode(false);
});

it("saves a named server with the loaded revisions and retains unrelated fields", async () => {
  const state = {
    target: { scope: "global" as const },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "revision", project: null },
    personal: { mcpServers: { server: { command: "program", extra: true } } },
    project: null,
  };
  vi.mocked(loadMcpConfig).mockResolvedValue(state);
  vi.mocked(saveMcpConfig).mockResolvedValue();
  let editor!: ReturnType<typeof useMcpConfig>;
  function Fixture() {
    editor = useMcpConfig(undefined, true);
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    await act(async () => editor.openDialog());
    await act(async () => editor.edit("server"));
    await act(async () =>
      editor.setDraft(
        (previous) =>
          previous && {
            ...previous,
            text: '{"command":"program","extra":true,"enabled":false}',
          },
      ),
    );
    expect(editor.dirty).toBe(true);
    await act(async () => editor.save());
    expect(saveMcpConfig).toHaveBeenCalledWith({
      action: "save",
      target: state.target,
      revisions: state.revisions,
      projectTrusted: null,
      changes: [
        {
          action: "set",
          server: "server",
          path: [],
          value: { command: "program", extra: true, enabled: false },
        },
      ],
    });
    expect(editor.draft).toBeUndefined();
    expect(editor.notice).toContain("Reload each affected conversation");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps a conflicted draft and blocks an automatic retry", async () => {
  vi.mocked(loadMcpConfig).mockResolvedValue({
    target: { scope: "global" },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "old", project: null },
    personal: { mcpServers: { server: { command: "program" } } },
    project: null,
  });
  vi.mocked(saveMcpConfig).mockRejectedValue(
    new HttpError("Changed elsewhere.", 409, "mcp-config-conflict"),
  );
  let editor!: ReturnType<typeof useMcpConfig>;
  function Fixture() {
    editor = useMcpConfig(undefined, true);
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    await act(async () => editor.openDialog());
    await act(async () => editor.edit("server"));
    await act(async () =>
      editor.setDraft((previous) => previous && { ...previous, text: '{"command":"new"}' }),
    );
    await act(async () => editor.save());
    expect(editor.needsReload).toBe(true);
    expect(editor.draft?.text).toBe('{"command":"new"}');
    await act(async () => editor.save());
    expect(saveMcpConfig).toHaveBeenCalledTimes(1);
    await act(async () => editor.reload());
    expect(editor.confirm).toBe("reload");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not save a draft loaded from a previous backend", async () => {
  vi.mocked(loadMcpConfig).mockResolvedValue({
    target: { scope: "global" },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "revision", project: null },
    personal: { mcpServers: { server: { command: "program" } } },
    project: null,
  });
  let editor!: ReturnType<typeof useMcpConfig>;
  function Fixture() {
    editor = useMcpConfig(undefined, true);
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    await act(async () => editor.openDialog());
    await act(async () => editor.edit("server"));
    setRemoteMode(false);
    await act(async () => root.render(<Fixture />));
    expect(editor.connectionChanged).toBe(true);
    await act(async () => editor.save());
    expect(saveMcpConfig).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("keeps the draft and blocks retry and backend switching after a confirmed save fails to reload", async () => {
  const state = {
    target: { scope: "global" as const },
    personalPath: "personal",
    projectPath: null,
    projectTrusted: null,
    revisions: { personal: "revision", project: null },
    personal: { mcpServers: { server: { command: "program" } } },
    project: null,
  };
  vi.mocked(loadMcpConfig)
    .mockResolvedValueOnce(state)
    .mockRejectedValueOnce(new Error("Cannot reload"));
  vi.mocked(saveMcpConfig).mockResolvedValue();
  let editor!: ReturnType<typeof useMcpConfig>;
  function Fixture() {
    editor = useMcpConfig(undefined, true);
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture />));
    await act(async () => editor.openDialog());
    await act(async () => editor.edit("server"));
    await act(async () =>
      editor.setDraft((previous) => previous && { ...previous, text: '{"command":"new"}' }),
    );
    await act(async () => editor.save());
    expect(editor.error).toContain("saved, but could not be reloaded");
    expect(editor.needsReload).toBe(true);
    expect(editor.draft?.text).toBe('{"command":"new"}');
    await act(async () => editor.save());
    expect(saveMcpConfig).toHaveBeenCalledTimes(1);
    await expect(startBackendSwitch().prepare()).rejects.toThrow(
      "Save or discard the MCP draft before quitting.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("requires a reload if the selected session changes during a save, even if it changes back", async () => {
  vi.mocked(loadMcpConfig).mockImplementation(async (target) => ({
    target,
    personalPath: "personal",
    projectPath: "project",
    projectTrusted: true,
    revisions: { personal: "one", project: "two" },
    personal: { mcpServers: { server: { command: "program" } } },
    project: {},
  }));
  let finish!: () => void;
  vi.mocked(saveMcpConfig).mockImplementation(
    () => new Promise<void>((resolve) => (finish = resolve)),
  );
  let editor!: ReturnType<typeof useMcpConfig>;
  function Fixture({ sessionId }: { sessionId: string }) {
    editor = useMcpConfig(sessionId, true);
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Fixture sessionId="first" />));
    await act(async () => editor.openDialog());
    await act(async () => editor.edit("server"));
    await act(async () =>
      editor.setDraft((previous) => previous && { ...previous, text: '{"command":"new"}' }),
    );
    await act(async () => editor.save());
    await act(async () => root.render(<Fixture sessionId="second" />));
    await act(async () => root.render(<Fixture sessionId="first" />));
    await act(async () => finish());
    expect(editor.needsReload).toBe(true);
    expect(editor.draft?.text).toBe('{"command":"new"}');
    expect(editor.error).toContain("saved on the original backend");
    expect(loadMcpConfig).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
