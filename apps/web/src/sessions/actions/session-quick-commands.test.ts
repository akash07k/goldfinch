import { afterEach, expect, it, vi } from "vite-plus/test";
import { loadAssistantText, reloadConversation } from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { writeClipboardText } from "../../platform/clipboard";
import { createSessionReferences } from "../session-references";
import { setRemoteController, setRemoteMode } from "../../platform/http";
import { quickSessionCommand } from "./session-quick-commands";

vi.mock("../../conversation/conversation", () => ({
  loadAssistantText: vi.fn(),
  reloadConversation: vi.fn(),
}));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../platform/clipboard", () => ({ writeClipboardText: vi.fn() }));

afterEach(() => {
  setRemoteMode(false);
  vi.resetAllMocks();
});

it("reports a completed copy after the draft changes without changing the new draft", async () => {
  let finish!: (copied: boolean) => void;
  let draft = "/copy";
  vi.mocked(loadAssistantText).mockResolvedValue("Assistant reply");
  vi.mocked(writeClipboardText).mockReturnValue(new Promise((resolve) => (finish = resolve)));

  const command = quickSessionCommand(
    "one",
    "one",
    "copy",
    undefined,
    () => draft === "/copy",
    () => "Session",
  );
  if (!command) throw new Error("Copy did not start.");
  await vi.waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("Assistant reply"));
  draft = "New draft";
  finish(true);
  await command;

  expect(draft).toBe("New draft");
  expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Last assistant response copied.");
});

it.each(["rename", "replacement backend"])(
  "uses safe session identification after a %s",
  async (change) => {
    setRemoteMode(true);
    setRemoteController("first");
    const references = createSessionReferences();
    const session = {
      sessionId: "one",
      name: "Original",
      cwd: "C:\\project",
      status: "ready" as const,
      idle: true,
      inputs: [],
      diagnostics: [],
      entries: [],
    };
    references.setConversation({ type: "conversation-state", session });
    let finish!: () => void;
    vi.mocked(reloadConversation).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    let active = true;
    const command = quickSessionCommand(
      "one",
      "one",
      "reload",
      undefined,
      () => active,
      references.capture("one"),
    );
    if (!command) throw new Error("Reload did not start.");
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Reloading Pi resources.");
    active = false;
    if (change === "replacement backend") setRemoteController("second");
    references.setConversation({
      type: "conversation-state",
      session: { ...session, name: change === "rename" ? "Renamed" : "Replacement" },
    });
    finish();
    await command;
    expect(toastForeground).toHaveBeenCalledWith(
      `Pi resources reloaded in session ${change === "rename" ? "Renamed" : "Unavailable session"}.`,
      "success",
    );
  },
);
