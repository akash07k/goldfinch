// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { SessionDelete } from "./session-delete";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("dismisses a late preparation after the dialog unmounts without deleting", async () => {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let resolvePrepare!: (response: Response) => void;
  const preparation = new Promise<Response>((resolve) => {
    resolvePrepare = resolve;
  });
  const fetch = vi.fn(async (_url: string, options: RequestInit) => {
    if (typeof options.body !== "string") throw new Error("Missing request body");
    const request = JSON.parse(options.body) as { action: string };
    if (request.action === "prepare") return preparation;
    return new Response(JSON.stringify({ ok: true }));
  });
  vi.stubGlobal("fetch", fetch);
  const invoke = vi.fn().mockResolvedValue(undefined);
  window.__TAURI__ = { core: { invoke } };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let mounted = true;
  try {
    await act(async () =>
      root.render(
        <SessionDelete
          target={{
            cwd: "C:\\project",
            sessionFile: "C:\\sessions\\one.jsonl",
            sessionId: "one",
            label: "One",
          }}
          canManage
          onClose={vi.fn()}
          onDeleted={vi.fn()}
        />,
      ),
    );
    const form = document.querySelector("form");
    if (!form) throw new Error("Missing deletion form");
    const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
    if (!submit) throw new Error("Missing deletion button");
    submit.focus();
    await act(async () =>
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(document.activeElement?.textContent).toBe("Preparing session shutdown.");
    await act(async () => root.unmount());
    mounted = false;
    await act(async () => {
      resolvePrepare(new Response(JSON.stringify({ token: "prepared", unsaved: false })));
      await preparation;
    });
    await vi.waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/conversation/deletion",
        expect.objectContaining({ body: JSON.stringify({ action: "dismiss", token: "prepared" }) }),
      ),
    );
    expect(invoke).not.toHaveBeenCalledWith("plugin:desktop|recycle_session", expect.anything());
    expect(
      fetch.mock.calls.some(
        ([, options]) =>
          typeof options.body === "string" && options.body.includes("delete-permanently"),
      ),
    ).toBe(false);
  } finally {
    if (mounted) await act(async () => root.unmount());
    container.remove();
    delete window.__TAURI__;
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    hasFocus.mockRestore();
  }
});
