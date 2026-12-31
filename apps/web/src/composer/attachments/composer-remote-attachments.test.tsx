// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { button, click, container, paste, render } from "./composer-attachments.fixture";
import { sendConversation } from "../../conversation/conversation";
import { chooseAttachments, clipboardFiles, hasDesktop } from "../../platform/platform";
import { HttpError, setRemoteController, setRemoteMode } from "../../platform/http";
import { startBackendSwitch } from "../../platform/quit-draft";
import { toastForeground } from "../../feedback/foreground-toast";

afterEach(() => {
  setRemoteMode(false);
  vi.unstubAllGlobals();
});

it("selects a frontend file and sends its uploaded backend path", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ path: "/backend/uploads/notes.txt" }));
  vi.stubGlobal("fetch", fetch);
  await render();
  const input = container?.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("Missing file input");
  vi.spyOn(input, "click").mockImplementation(() => {});
  await click("Attach files");
  const file = new File(["content"], "notes.txt");
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  expect(container?.textContent).toContain("notes.txt");
  expect(container?.textContent).toContain("not restored after reloading");
  expect(document.activeElement).toBe(button("Attach files"));
  await click("Send");
  await vi.waitFor(() => expect(sendConversation).toHaveBeenCalledOnce());
  expect(vi.mocked(sendConversation).mock.calls[0]?.[0].attachments).toEqual([
    { type: "file", path: "/backend/uploads/notes.txt" },
  ]);
  expect(fetch.mock.calls[0]?.[1]?.body).toBe(file);
  expect(chooseAttachments).not.toHaveBeenCalled();
});

it("pastes a remote file without reading a native clipboard path", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ path: "/backend/file" })),
  );
  await render();
  await act(async () => paste([new File(["x"], "pasted.txt", { type: "text/plain" })]));
  expect(container?.textContent).toContain("pasted.txt");
  await click("Send");
  await vi.waitFor(() =>
    expect(sendConversation).toHaveBeenCalledWith(
      expect.objectContaining({ attachments: [{ type: "file", path: "/backend/file" }] }),
    ),
  );
  expect(clipboardFiles).not.toHaveBeenCalled();
});

it("releases a canceled file picker and keeps the attach button focused", async () => {
  setRemoteMode(true);
  await render();
  const input = container?.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("Missing file input");
  vi.spyOn(input, "click").mockImplementation(() => {});
  await click("Attach files");
  expect(unavailable(button("Choosing files..."))).toBe(true);
  await act(async () => input.dispatchEvent(new Event("cancel")));
  expect(unavailable(button("Attach files"))).toBe(false);
  expect(document.activeElement).toBe(button("Attach files"));
});

it("waits for a remote file picker before warning about attachments during a switch", async () => {
  setRemoteMode(true);
  await render();
  const input = container?.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("Missing file input");
  vi.spyOn(input, "click").mockImplementation(() => {});
  await click("Attach files");
  const transition = startBackendSwitch();
  try {
    let prepared = false;
    const result = transition.prepare().then((value) => {
      prepared = true;
      return value;
    });
    await Promise.resolve();
    expect(prepared).toBe(false);
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [new File(["x"], "notes.txt")],
    });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    expect((await result).attachments).toEqual([
      { cwd: "C:\\project", sessionFile: "C:\\session.jsonl", count: 1 },
    ]);
    await transition.settle(false);
  } finally {
    transition.cancel();
  }
});

it("retains the draft and backend file when send admission is uncertain", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ path: "/backend/uploads/notes.txt" }));
  vi.stubGlobal("fetch", fetch);
  vi.mocked(sendConversation).mockRejectedValueOnce(new Error("Connection lost"));
  await render();
  await act(async () => paste([new File(["content"], "notes.txt")]));
  await click("Send");
  await vi.waitFor(() =>
    expect(container?.textContent).toContain("Uploaded files were kept on the backend"),
  );
  expect(container?.textContent).toContain("Send admission is uncertain");
  expect(container?.textContent).toContain("notes.txt");
  expect(fetch).toHaveBeenCalledOnce();
});

it("reports an interrupted upload without claiming a message was sent", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("Connection lost")),
  );
  await render();
  await act(async () => paste([new File(["content"], "notes.txt")]));
  await click("Send");
  await vi.waitFor(() => expect(container?.textContent).toContain("No message was sent."));
  expect(container?.textContent).toContain("may remain on the backend");
  expect(container?.textContent).not.toContain("Send admission is uncertain");
  expect(container?.textContent).toContain("notes.txt");
  expect(sendConversation).not.toHaveBeenCalled();
});

it("warns before a browser discards selected attachments, except after a confirmed switch", async () => {
  setRemoteMode(true);
  vi.mocked(hasDesktop).mockReturnValue(false);
  await render();
  await act(async () => paste([new File(["content"], "notes.txt")]));
  const attempt = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(attempt()).toBe(true);
  let transition!: ReturnType<typeof startBackendSwitch>;
  await act(async () => {
    transition = startBackendSwitch();
  });
  try {
    await act(async () => {
      await transition.prepare();
    });
    expect(attempt()).toBe(true);
    await act(async () => {
      await transition.settle(false);
    });
    expect(attempt()).toBe(false);
  } finally {
    await act(async () => transition.cancel());
  }
  expect(attempt()).toBe(true);
  await click("Remove");
  expect(attempt()).toBe(false);
});

it("leaves desktop Quit handling in control of attachment warnings", async () => {
  setRemoteMode(true);
  vi.mocked(hasDesktop).mockReturnValue(true);
  Object.defineProperty(window, "__TAURI__", {
    configurable: true,
    value: { core: { invoke: vi.fn() } },
  });
  try {
    await render();
    await act(async () => paste([new File(["content"], "notes.txt")]));
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  } finally {
    delete window.__TAURI__;
  }
});

it("warns before leaving with an unreviewed uncertain send", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  vi.mocked(hasDesktop).mockReturnValue(false);
  vi.mocked(sendConversation).mockRejectedValueOnce(new Error("Connection lost"));
  await render();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing message editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      editor,
      "hello",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Send");
  await vi.waitFor(() => expect(container?.textContent).toContain("Send admission is uncertain"));
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  await click("I reviewed the conversation");
  const reviewed = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(reviewed);
  expect(reviewed.defaultPrevented).toBe(false);
});

it("reports an accepted send accurately when its controller changes", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  let accept!: () => void;
  vi.mocked(sendConversation).mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
  await render();
  const editor = container?.querySelector("textarea");
  if (!editor) throw new Error("Missing message editor");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      editor,
      "hello",
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Send");
  setRemoteController(undefined);
  setRemoteController("second");
  await act(async () => accept());
  expect(container?.textContent).toContain("The backend accepted the previous send.");
  expect(container?.textContent).not.toContain("Send admission is uncertain");
  expect(container?.textContent).not.toContain("Cannot send:");
  expect(toastForeground).toHaveBeenCalledWith(expect.stringContaining("Send accepted"), "error");
  expect(toastForeground).not.toHaveBeenCalledWith(expect.stringContaining("Cannot send"), "error");
  expect(editor.value).toBe("hello");
  vi.mocked(sendConversation).mockRejectedValueOnce(
    new HttpError("Rejected", 409, "prompt-rejected"),
  );
  await click("Send");
  expect(sendConversation).toHaveBeenCalledOnce();
  expect(container?.textContent).toContain("The backend accepted the previous send.");
  await click("I reviewed the conversation");
  await click("Send");
  expect(container?.textContent).toContain("Cannot send: Rejected");
  expect(container?.textContent).toContain("A previous send could not be confirmed.");
});
