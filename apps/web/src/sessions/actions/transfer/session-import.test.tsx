// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { prepareConversationImport } from "../../../conversation/conversation";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { chooseSessionFile } from "../../../platform/platform";
import { installQuitDraftBridge } from "../../../platform/quit-draft";
import { SessionImport, type SessionImportControl } from "./session-import";

vi.mock("../../../conversation/conversation", () => ({ prepareConversationImport: vi.fn() }));
vi.mock("../../../platform/platform", () => ({ chooseSessionFile: vi.fn() }));
vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("confirms the import and keeps cancellation from switching sessions", async () => {
  const control = createRef<SessionImportControl>();
  const switchSession = vi.fn().mockResolvedValue(true);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const button = (label: string) => {
    const result = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    );
    if (!result) throw new Error(`Missing ${label}`);
    return result;
  };
  try {
    await act(async () =>
      root.render(
        <SessionImport sessionId="one" controlRef={control} switchSession={switchSession} />,
      ),
    );
    vi.mocked(chooseSessionFile).mockResolvedValueOnce(null);
    let result!: Promise<void | "canceled">;
    await act(async () => {
      result = control.current!.show("one", undefined, () => true) as Promise<void | "canceled">;
      void result.catch(() => {});
    });
    await expect(result).resolves.toBe("canceled");
    expect(announceForeground).toHaveBeenCalledWith("Import canceled.");
    expect(prepareConversationImport).not.toHaveBeenCalled();

    vi.mocked(chooseSessionFile).mockResolvedValueOnce("C:\\imports\\one.jsonl");
    await act(async () => {
      result = control.current!.show("one", undefined, () => true) as Promise<void | "canceled">;
      void result.catch(() => {});
    });
    expect(document.body.textContent).toContain("Open C:\\imports\\one.jsonl?");
    const reply = vi.fn().mockResolvedValue(undefined);
    const uninstall = installQuitDraftBridge(reply);
    try {
      await act(async () =>
        window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" })),
      );
      await vi.waitFor(() =>
        expect(reply).toHaveBeenCalledWith(
          "quit",
          "Finish or cancel session import before quitting.",
          [],
        ),
      );
    } finally {
      uninstall();
    }
    await act(async () => button("Cancel").click());
    await expect(result).resolves.toBe("canceled");
    expect(switchSession).not.toHaveBeenCalled();

    const target = { cwd: "C:\\project", sessionFile: "C:\\sessions\\one.jsonl" };
    vi.mocked(prepareConversationImport).mockResolvedValueOnce(target);
    await act(async () => {
      result = control.current!.show("one", '"C:\\imports\\one.jsonl"', () => true) as Promise<
        void | "canceled"
      >;
      void result.catch(() => {});
    });
    await act(async () => button("Import session").click());
    await expect(result).resolves.toBeUndefined();
    expect(prepareConversationImport).toHaveBeenCalledWith("one", "C:\\imports\\one.jsonl");
    expect(announceForeground).toHaveBeenCalledWith("Importing session.");
    expect(switchSession).toHaveBeenCalledWith(target);

    vi.mocked(prepareConversationImport).mockResolvedValueOnce(target);
    switchSession.mockResolvedValueOnce(false);
    await act(async () => {
      result = control.current!.show("one", "C:\\imports\\one.jsonl", () => true) as Promise<
        void | "canceled"
      >;
      void result.catch(() => {});
    });
    await act(async () => button("Import session").click());
    await expect(result).rejects.toThrow(`Check ${target.sessionFile} before retrying`);

    vi.mocked(prepareConversationImport).mockRejectedValueOnce(new Error("Connection lost."));
    await act(async () => {
      result = control.current!.show("one", "C:\\imports\\one.jsonl", () => true) as Promise<
        void | "canceled"
      >;
      void result.catch(() => {});
    });
    await act(async () => button("Import session").click());
    await expect(result).rejects.toThrow("Check session storage before retrying");
  } finally {
    await act(async () => root.unmount());
    vi.resetAllMocks();
  }
});
