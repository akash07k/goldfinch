import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { setRemoteMode } from "./http";
import {
  beginDeletionDecision,
  checkUpdates,
  chooseAttachments,
  chooseSessionFile,
  clipboardFiles,
  chooseSessionStorageFolder,
  chooseWorkingDirectory,
  desktopAction,
  desktopVersion,
  desktopQuitDraftReply,
  desktopStatus,
  downloadUpdate,
  endDeletionDecision,
  installUpdate,
  openBrowserTaskManager,
  openProviderUrl,
  recycleSession,
} from "./platform";

afterEach(() => {
  setRemoteMode(false);
  vi.unstubAllGlobals();
});

describe("desktop boundary", () => {
  it("does not pass remote paths or local attachments to native file operations", async () => {
    setRemoteMode(true);
    const invoke = vi.fn();
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(chooseWorkingDirectory()).rejects.toThrow("backend");
    await expect(chooseSessionStorageFolder()).rejects.toThrow("backend");
    await expect(chooseSessionFile("import")).rejects.toThrow("remote backend");
    await expect(chooseAttachments()).rejects.toThrow("uploaded");
    await expect(clipboardFiles(["file"])).rejects.toThrow("uploaded");
    await expect(beginDeletionDecision()).rejects.toThrow("Recycle Bin");
    await expect(
      recycleSession({ cwd: "/project", sessionFile: "/session", sessionId: "one" }),
    ).rejects.toThrow("Recycle Bin");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("disables native actions in a standalone browser", async () => {
    vi.stubGlobal("window", {});
    await expect(desktopAction("open-logs")).rejects.toThrow("unavailable");
  });

  it("opens a valid provider URL in a separate browser tab without exposing an opener", async () => {
    const link = { href: "", target: "", rel: "", click: vi.fn() };
    const createElement = vi.fn().mockReturnValue(link);
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", { createElement });
    await openProviderUrl("https://example.test/device?code=fixture");
    expect(link).toMatchObject({
      href: "https://example.test/device?code=fixture",
      target: "_blank",
      rel: "noopener noreferrer",
    });
    expect(link.click).toHaveBeenCalledOnce();
    for (const invalid of ["javascript:alert(1)", "https://user:secret@example.test", "invalid"]) {
      await expect(openProviderUrl(invalid)).rejects.toThrow("provider URL is invalid");
    }
    expect(createElement).toHaveBeenCalledOnce();
  });

  it("requests only the named action from the shell and surfaces its errors", async () => {
    const invoke = vi.fn().mockRejectedValue(new Error("Cannot open settings file."));
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(desktopAction("open-settings")).rejects.toThrow("Cannot open settings file.");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("plugin:desktop|action", {
      action: "open-settings",
    });
  });

  it("returns separate native warnings and rejects malformed status", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(["Backend operation failed.", "Another warning."])
      .mockResolvedValueOnce("Backend operation failed.");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(desktopStatus()).resolves.toEqual([
      "Backend operation failed.",
      "Another warning.",
    ]);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("plugin:desktop|action", { action: "status" });
    await expect(desktopStatus()).rejects.toThrow("Invalid desktop status.");
  });

  it("requests Quit through the scoped desktop action", async () => {
    const invoke = vi.fn().mockResolvedValue(null);
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await desktopAction("quit");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("plugin:desktop|action", { action: "quit" });
  });

  it("uses separate commands for checking, downloading and installing updates", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ status: "available", version: "0.1.1", notes: "- Fixed" })
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ status: "available", version: 3, notes: "" })
      .mockResolvedValueOnce({ status: "available", version: "0.1.1", notes: 3 });
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(checkUpdates()).resolves.toEqual({
      status: "available",
      version: "0.1.1",
      notes: "- Fixed",
    });
    await downloadUpdate();
    await installUpdate();
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "plugin:desktop|check_updates",
      "plugin:desktop|download_update",
      "plugin:desktop|install_update",
    ]);
    await expect(checkUpdates()).rejects.toThrow("Invalid update check result.");
    await expect(checkUpdates()).rejects.toThrow("Invalid update check result.");
  });

  it("passes an explicit desktop prerelease choice to the native check", async () => {
    const invoke = vi.fn().mockResolvedValue({ status: "no-update" });
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await checkUpdates(true);
    await checkUpdates(false);
    expect(invoke).toHaveBeenNthCalledWith(1, "plugin:desktop|check_updates", {
      includePrerelease: true,
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "plugin:desktop|check_updates", {
      includePrerelease: false,
    });
  });

  it("recognizes unsupported desktop updates without hiding native errors", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ status: "unsupported" })
      .mockRejectedValueOnce(new Error("Broken managed package"));
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(checkUpdates()).resolves.toEqual({ status: "unsupported" });
    await expect(checkUpdates()).rejects.toThrow("Broken managed package");
  });

  it("reads the desktop version separately from the connected backend", async () => {
    const invoke = vi.fn().mockResolvedValueOnce("1.2.3-beta.1").mockResolvedValueOnce(null);
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(desktopVersion()).resolves.toBe("1.2.3-beta.1");
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|desktop_version");
    await expect(desktopVersion()).rejects.toThrow("Invalid desktop version.");
  });

  it("requests the browser task manager through its scoped command and surfaces failures", async () => {
    const invoke = vi.fn().mockRejectedValue("WebView unavailable");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(openBrowserTaskManager()).rejects.toThrow("WebView unavailable");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("plugin:desktop|open_browser_task_manager");
  });

  it.each([
    ["folder picker", () => chooseWorkingDirectory()],
    ["log folder", () => desktopAction("open-logs")],
  ])("turns a native %s rejection string into an error", async (_name, run) => {
    const invoke = vi.fn().mockRejectedValue("Cannot open: access denied.");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(run()).rejects.toBeInstanceOf(Error);
    await expect(run()).rejects.toThrow("Cannot open: access denied.");
  });

  it("sends the draft acknowledgment to the scoped native command", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await desktopQuitDraftReply("17", null, []);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("plugin:desktop|quit_draft_reply", {
      requestId: "17",
      error: null,
      attachments: [],
    });
  });

  it("includes the local draft count in the native Quit acknowledgment", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await desktopQuitDraftReply("17", null, [], 2);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("plugin:desktop|quit_draft_reply", {
      requestId: "17",
      error: null,
      attachments: [],
      localDrafts: 2,
    });
  });

  it("returns the selected folder, cancellation, and native errors", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce("C:\\project")
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error("Cannot open the folder picker."));
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(chooseWorkingDirectory()).resolves.toBe("C:\\project");
    await expect(chooseWorkingDirectory()).resolves.toBeNull();
    await expect(chooseWorkingDirectory()).rejects.toThrow("Cannot open the folder picker.");
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|choose_folder", {
      purpose: "working-directory",
    });
  });

  it("requests a storage folder with its own picker purpose", async () => {
    const invoke = vi.fn().mockResolvedValue("C:\\sessions");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(chooseSessionStorageFolder()).resolves.toBe("C:\\sessions");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("plugin:desktop|choose_folder", {
      purpose: "session-storage",
    });
  });

  it("requests session file paths and reports cancellation and picker errors", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce("C:\\sessions\\one.jsonl")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("")
      .mockRejectedValueOnce("Cannot open picker.");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(chooseSessionFile("import")).resolves.toBe("C:\\sessions\\one.jsonl");
    await expect(chooseSessionFile("export-html")).resolves.toBeNull();
    await expect(chooseSessionFile("export-jsonl")).rejects.toThrow("Invalid session file picker");
    await expect(chooseSessionFile("import")).rejects.toThrow("Cannot open picker.");
    expect(invoke).toHaveBeenNthCalledWith(1, "plugin:desktop|choose_session_file", {
      purpose: "import",
    });
    expect(invoke).toHaveBeenNthCalledWith(2, "plugin:desktop|choose_session_file", {
      purpose: "export-html",
    });
  });

  it("returns selected attachments or cancellation and reports picker errors", async () => {
    const files = [
      { path: "C:\\project\\one.txt", size: 0, sizeError: null },
      { path: "C:\\project\\two.png", size: null, sizeError: "Access denied" },
    ];
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(files)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([{ ...files[0], size: -1 }])
      .mockResolvedValueOnce([{ ...files[1], sizeError: null }])
      .mockRejectedValueOnce("The picker failed.");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(chooseAttachments()).resolves.toEqual(files);
    await expect(chooseAttachments()).resolves.toBeNull();
    await expect(chooseAttachments()).rejects.toThrow("Invalid file picker result");
    await expect(chooseAttachments()).rejects.toThrow("Invalid file picker result");
    await expect(chooseAttachments()).rejects.toThrow("The picker failed.");
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|choose_attachments");
  });

  it("validates clipboard file paths and reports native errors", async () => {
    const file = {
      path: "C:\\project\\one.txt",
      size: 10,
      sizeError: null,
      digest: null,
      comparisonError: null,
    };
    const invoke = vi
      .fn()
      .mockResolvedValueOnce([file])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...file, digest: "invalid" }])
      .mockRejectedValueOnce("Clipboard changed.");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(clipboardFiles(["one.txt"])).resolves.toEqual([file]);
    await expect(clipboardFiles([])).resolves.toEqual([]);
    await expect(clipboardFiles([])).rejects.toThrow("Invalid clipboard file result");
    await expect(clipboardFiles([])).rejects.toThrow("Clipboard changed.");
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|clipboard_files", { names: ["one.txt"] });
  });

  it("preserves native deletion outcomes and errors", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ outcome: "recycled" })
      .mockResolvedValueOnce({ outcome: "permanently-deleted" })
      .mockResolvedValueOnce({ outcome: "canceled-or-aborted" })
      .mockResolvedValueOnce({ outcome: "recycled", warning: "Windows operation failed" })
      .mockResolvedValueOnce({
        outcome: "permanently-deleted",
        cleanupError: "Backend unavailable",
        warning: "Windows operation failed",
      })
      .mockResolvedValueOnce("unknown")
      .mockRejectedValueOnce("Cannot release deletion ownership.");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    const session = { cwd: "C:\\project", sessionFile: "C:\\sessions\\one", sessionId: "one" };
    await expect(recycleSession(session)).resolves.toEqual({ outcome: "recycled" });
    await expect(recycleSession(session)).resolves.toEqual({ outcome: "permanently-deleted" });
    await expect(recycleSession(session)).resolves.toEqual({ outcome: "canceled-or-aborted" });
    await expect(recycleSession(session)).resolves.toEqual({
      outcome: "recycled",
      warning: "Windows operation failed",
    });
    await expect(recycleSession(session)).resolves.toEqual({
      outcome: "permanently-deleted",
      cleanupError: "Backend unavailable",
      warning: "Windows operation failed",
    });
    await expect(recycleSession(session)).rejects.toThrow("did not report");
    await expect(recycleSession(session)).rejects.toThrow("Cannot release deletion ownership.");
    expect(invoke).toHaveBeenCalledWith("plugin:desktop|recycle_session", session);
  });

  it("uses a caller-known decision ID for acquisition, recycling and release", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ outcome: "recycled" });
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    const decisionId = await beginDeletionDecision();
    const session = {
      cwd: "C:\\project",
      sessionFile: "C:\\sessions\\one",
      sessionId: "one",
      token: "prepared",
      decisionId,
    };
    expect(invoke).toHaveBeenNthCalledWith(1, "plugin:desktop|begin_deletion_decision", {
      decisionId,
    });
    await recycleSession(session);
    await endDeletionDecision(decisionId);
    expect(invoke).toHaveBeenNthCalledWith(2, "plugin:desktop|recycle_session", session);
    expect(invoke).toHaveBeenNthCalledWith(3, "plugin:desktop|end_deletion_decision", {
      decisionId,
    });
  });

  it("attempts to release an uncertain acquisition and reports when release is also uncertain", async () => {
    const invoke = vi
      .fn()
      .mockRejectedValueOnce("Response lost")
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce("Response lost again")
      .mockRejectedValueOnce("Release failed");
    vi.stubGlobal("window", { __TAURI__: { core: { invoke } } });
    await expect(beginDeletionDecision()).rejects.toThrow("No session was deleted");
    expect(invoke.mock.calls[0]?.[1]).toEqual(invoke.mock.calls[1]?.[1]);
    await expect(beginDeletionDecision()).rejects.toThrow(
      /Quit may wait.*in-memory attachments will be lost.*Release failed/,
    );
    expect(invoke.mock.calls[2]?.[1]).toEqual(invoke.mock.calls[3]?.[1]);
  });
});
