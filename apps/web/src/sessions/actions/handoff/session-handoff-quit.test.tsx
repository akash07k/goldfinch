// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createDraftRoot as createRoot } from "../../../test-support/draft-root";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState } from "contracts";
import { generateHandoff, loadModels } from "../../../conversation/conversation";
import { toastForeground } from "../../../feedback/foreground-toast";
import { HttpError } from "../../../platform/http";
import { startBackendSwitch } from "../../../platform/quit-draft";
import { createSessionReferences } from "../../session-references";
import { SessionReferencesProvider } from "../../session-references-provider";
import { SessionHandoff, type SessionHandoffControl } from "./session-handoff";

vi.mock("../../../conversation/conversation", () => ({
  generateHandoff: vi.fn(),
  loadModels: vi.fn(),
}));
vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const model = { provider: "p", id: "m", name: "Model" };
const session: NonNullable<ConversationState["session"]> = {
  sessionId: "source",
  cwd: "C:\\project",
  sessionFile: "C:\\source.jsonl",
  status: "ready",
  idle: true,
  inputs: [],
  diagnostics: [],
  entries: [],
  model,
  thinkingLevel: "high",
};

it("blocks quitting during a handoff and keeps the instructions of a failed one", async () => {
  let fail!: (error: Error) => void;
  vi.mocked(loadModels).mockResolvedValue({ all: [model], scoped: [] });
  vi.mocked(generateHandoff).mockReturnValue(new Promise((_, reject) => (fail = reject)));
  const control = createRef<SessionHandoffControl>();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const show = (command: string) =>
    act(async () => {
      expect(control.current?.show("source", command, () => true)).toBe(true);
    });
  try {
    await act(async () =>
      root.render(
        <SessionReferencesProvider references={createSessionReferences()}>
          <SessionHandoff
            session={session}
            controlRef={control}
            generation={{ current: 0 }}
            isDraftMounted={() => false}
            switchSession={vi.fn()}
          />
        </SessionReferencesProvider>,
      ),
    );
    await show("--live --same Keep this");
    await act(async () =>
      [...document.querySelectorAll("button")]
        .find((item) => item.textContent === "Generate handoff")!
        .click(),
    );
    const pending = startBackendSwitch();
    await act(async () => {
      await expect(pending.prepare()).rejects.toThrow(
        "Finish, cancel or discard the handoff before quitting.",
      );
    });
    const leave = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(true);
    await act(async () => fail(new HttpError("Writer failed", 409, "handoff-failed")));
    expect(toastForeground).toHaveBeenCalledWith(
      "Writer failed Your instructions are kept for the next /handoff.",
      "error",
    );
    await show("--live --same");
    expect(document.querySelector<HTMLTextAreaElement>("#handoff-instructions")?.value).toBe(
      "Keep this",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
