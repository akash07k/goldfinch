// @vitest-environment happy-dom
import { act, useRef, type RefObject } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { stopConversation } from "../../conversation/conversation";
import { setRemoteMode } from "../../platform/http";
import { installQuitDraftBridge, startBackendSwitch } from "../../platform/quit-draft";
import { createLocalDraftWriter } from "./local-draft-writer";
import { useDraftQuit, type PendingSend, type SendOutcome } from "./use-draft-quit";

vi.mock("../../conversation/conversation", () => ({ stopConversation: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Fixture({
  pendingSend,
  writer,
  uncertainSend,
}: {
  pendingSend: RefObject<PendingSend | undefined>;
  writer: ReturnType<typeof createLocalDraftWriter>;
  uncertainSend?: RefObject<boolean>;
}) {
  const defaultUncertain = useRef(false);
  useDraftQuit({
    pendingSend,
    uncertainSend: uncertainSend ?? defaultUncertain,
    writer,
    cwd: "/project",
    sessionFile: "/session",
    waitForAttachments: async () => {},
    attachmentSnapshot: () => [{ label: "file" }],
  });
  return null;
}

it("blocks switching while a completed uncertain send remains unreviewed", async () => {
  const writer = createLocalDraftWriter(
    "",
    () => {},
    () => {},
  );
  const uncertain = { current: true };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let transition: ReturnType<typeof startBackendSwitch> | undefined;
  try {
    await act(async () =>
      root.render(
        <Fixture pendingSend={{ current: undefined }} uncertainSend={uncertain} writer={writer} />,
      ),
    );
    transition = startBackendSwitch();
    await transition.prepare();
    await expect(transition.settle(false)).rejects.toThrow(
      "Check the conversation before switching",
    );
    uncertain.current = false;
    await expect(transition.settle(false)).resolves.toBeUndefined();
  } finally {
    transition?.cancel();
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not discard a pending uncertain send when draft saving also fails", async () => {
  const writer = createLocalDraftWriter(
    "",
    () => {
      throw new Error("Cannot save draft");
    },
    () => {},
  );
  writer.update("draft");
  let finish!: (value: SendOutcome) => void;
  const pending = new Promise<SendOutcome>((resolve) => (finish = resolve));
  const pendingSend = { current: { sessionId: "session", stopOnQuit: true, result: pending } };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let transition: ReturnType<typeof startBackendSwitch> | undefined;
  try {
    await act(async () => root.render(<Fixture pendingSend={pendingSend} writer={writer} />));
    transition = startBackendSwitch();
    expect((await transition.prepare()).unsavedDrafts).toEqual(["Cannot save draft"]);
    finish("uncertain");
    await expect(transition.settle(true)).rejects.toThrow(
      "Check the conversation before switching",
    );
  } finally {
    finish("uncertain");
    transition?.cancel();
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["accepted", "uncertain"] as const)(
  "waits for a pending %s send without stopping the backend conversation",
  async (outcome) => {
    let finish!: (value: SendOutcome) => void;
    const pending = new Promise<SendOutcome>((resolve) => {
      finish = resolve;
    });
    const pendingSend = { current: { sessionId: "session", stopOnQuit: true, result: pending } };
    const writer = createLocalDraftWriter(
      "",
      () => {},
      () => {},
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    let transition: ReturnType<typeof startBackendSwitch> | undefined;
    try {
      await act(async () => root.render(<Fixture pendingSend={pendingSend} writer={writer} />));
      transition = startBackendSwitch();
      expect(await transition.prepare()).toEqual({
        attachments: [{ cwd: "/project", sessionFile: "/session", count: 1 }],
        unsavedDrafts: [],
      });
      const settled = transition.settle(false);
      expect(stopConversation).not.toHaveBeenCalled();
      finish(outcome);
      if (outcome === "uncertain") {
        await expect(settled).rejects.toThrow("Check the conversation before switching");
      } else {
        await settled;
      }
      expect(stopConversation).not.toHaveBeenCalled();
    } finally {
      finish("accepted");
      transition?.cancel();
      await act(async () => root.unmount());
      container.remove();
      vi.clearAllMocks();
    }
  },
);

it("reports an unsaved draft and allows explicit discard without dropping its attachment warning", async () => {
  const writer = createLocalDraftWriter(
    "",
    () => {
      throw new Error("Cannot save draft");
    },
    () => {},
  );
  writer.update("draft");
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let transition: ReturnType<typeof startBackendSwitch> | undefined;
  try {
    await act(async () =>
      root.render(<Fixture pendingSend={{ current: undefined }} writer={writer} />),
    );
    transition = startBackendSwitch();
    expect(await transition.prepare()).toEqual({
      attachments: [{ cwd: "/project", sessionFile: "/session", count: 1 }],
      unsavedDrafts: ["Cannot save draft"],
    });

    await expect(transition.settle(false)).rejects.toThrow("Cannot save draft");
    await expect(transition.settle(true)).resolves.toBeUndefined();
  } finally {
    transition?.cancel();
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("waits for a remote send on Quit without stopping the remote conversation", async () => {
  let finish!: (value: SendOutcome) => void;
  const pending = new Promise<SendOutcome>((resolve) => (finish = resolve));
  const pendingSend = { current: { sessionId: "session", stopOnQuit: true, result: pending } };
  const writer = createLocalDraftWriter(
    "",
    () => {},
    () => {},
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const reply = vi.fn().mockResolvedValue(undefined);
  setRemoteMode(true);
  const dispose = installQuitDraftBridge(reply);
  try {
    await act(async () => root.render(<Fixture pendingSend={pendingSend} writer={writer} />));
    window.dispatchEvent(new CustomEvent("goldfinch:prepare-quit", { detail: "quit" }));
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("quit", null, expect.any(Array)));
    window.dispatchEvent(new CustomEvent("goldfinch:settle-quit", { detail: "settle" }));
    expect(stopConversation).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalledWith("settle", null, []);
    finish("accepted");
    await vi.waitFor(() => expect(reply).toHaveBeenCalledWith("settle", null, []));
    expect(stopConversation).not.toHaveBeenCalled();
  } finally {
    finish("accepted");
    dispose();
    setRemoteMode(false);
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
