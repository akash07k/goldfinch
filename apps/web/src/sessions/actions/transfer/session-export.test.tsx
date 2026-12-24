// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { exportConversation } from "../../../conversation/conversation";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { HttpError } from "../../../platform/http";
import { chooseSessionFile } from "../../../platform/platform";
import { installQuitDraftBridge } from "../../../platform/quit-draft";
import { SessionExport, type SessionExportControl } from "./session-export";

vi.mock("../../../conversation/conversation", () => ({ exportConversation: vi.fn() }));
vi.mock("../../../platform/platform", () => ({ chooseSessionFile: vi.fn() }));
vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("chooses a format, reports cancellation and confirms an overwrite", async () => {
  const control = createRef<SessionExportControl>();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (label: string) => {
    const result = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (!result) throw new Error(`Missing ${label}`);
    return result;
  };
  try {
    await act(async () => root.render(<SessionExport sessionId="session" controlRef={control} />));
    let result!: Promise<void | "canceled">;
    await act(async () => {
      result = control.current!.show("session", undefined, () => true) as Promise<
        void | "canceled"
      >;
    });
    await act(async () => button("Cancel").click());
    await expect(result).resolves.toBe("canceled");
    expect(announceForeground).toHaveBeenCalledWith("Export canceled.");
    await act(async () => {
      result = control.current!.show("session", undefined, () => true) as Promise<
        void | "canceled"
      >;
      void result.catch(() => {});
    });
    expect(document.body.textContent).toContain("Choose a format");
    vi.mocked(chooseSessionFile).mockResolvedValueOnce(null);
    await act(async () => button("Pi JSONL").click());
    await expect(result).resolves.toBe("canceled");
    expect(announceForeground).toHaveBeenCalledWith("Export canceled.");
    expect(exportConversation).not.toHaveBeenCalled();

    vi.mocked(exportConversation)
      .mockRejectedValueOnce(new HttpError("File already exists.", 409, "export-exists"))
      .mockResolvedValueOnce("C:\\exports\\one.html");
    await act(async () => {
      result = control.current!.show("session", '"C:\\exports\\one.html"', () => true) as Promise<
        void | "canceled"
      >;
      void result.catch(() => {});
    });
    expect(document.body.textContent).toContain("Replace C:\\exports\\one.html?");
    expect(exportConversation).toHaveBeenCalledWith({
      sessionId: "session",
      path: "C:\\exports\\one.html",
      format: "html",
      overwrite: false,
    });
    await act(async () => button("Replace file").click());
    await expect(result).resolves.toBeUndefined();
    expect(exportConversation).toHaveBeenLastCalledWith({
      sessionId: "session",
      path: "C:\\exports\\one.html",
      format: "html",
      overwrite: true,
    });

    vi.mocked(exportConversation).mockRejectedValueOnce(
      new HttpError("File already exists.", 409, "export-exists"),
    );
    await act(async () => {
      result = control.current!.show("session", "C:\\exports\\one.html", () => true) as Promise<
        void | "canceled"
      >;
      void result.catch(() => {});
    });
    const reply = vi.fn().mockResolvedValue(undefined);
    const uninstall = installQuitDraftBridge(reply);
    try {
      await act(async () =>
        window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
      );
      await vi.waitFor(() =>
        expect(reply).toHaveBeenCalledWith(
          "quit",
          "Finish or cancel session export before quitting.",
          [],
        ),
      );
    } finally {
      uninstall();
    }
    await act(async () => button("Cancel").click());
    await expect(result).resolves.toBe("canceled");
    expect(announceForeground).toHaveBeenCalledWith("Exporting session.");
    expect(announceForeground).toHaveBeenCalledWith(
      "Export canceled; the existing file was not changed.",
    );
    expect(exportConversation).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});
