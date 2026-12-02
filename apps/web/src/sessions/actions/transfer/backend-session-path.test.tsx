// @vitest-environment happy-dom
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { exportConversation, prepareConversationImport } from "../../../conversation/conversation";
import { announceForeground } from "../../../feedback/foreground-announcement";
import { HttpError, setRemoteMode } from "../../../platform/http";
import { chooseSessionFile } from "../../../platform/platform";
import { SessionImport, type SessionImportControl } from "./session-import";
import { SessionExport, type SessionExportControl } from "./session-export";

vi.mock("../../../conversation/conversation", () => ({
  prepareConversationImport: vi.fn(),
  exportConversation: vi.fn(),
}));
vi.mock("../../../platform/platform", () => ({ chooseSessionFile: vi.fn() }));
vi.mock("../../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === label);
  if (!found) throw new Error(`Missing ${label}`);
  return found;
}

async function enterPath(path: string) {
  const field = document.querySelector<HTMLInputElement>("#backend-session-file")!;
  expect(document.activeElement).toBe(field);
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", path, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("imports a session from an explicitly entered backend path", async () => {
  setRemoteMode(true);
  const control = createRef<SessionImportControl>();
  const switchSession = vi.fn().mockResolvedValue(true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const target = { cwd: "/srv/project", sessionFile: "/srv/sessions/imported.jsonl" };
  vi.mocked(prepareConversationImport).mockResolvedValueOnce(target);
  try {
    await act(async () =>
      root.render(
        <SessionImport sessionId="one" controlRef={control} switchSession={switchSession} />,
      ),
    );
    let result!: Promise<void>;
    await act(async () => {
      result = control.current!.show("one", undefined, () => true) as Promise<void>;
    });
    await enterPath("/srv/import.jsonl");
    await act(async () => button("Continue").click());
    expect(document.body.textContent).toContain("/srv/import.jsonl on the backend");
    await act(async () => button("Import session").click());
    await expect(result).resolves.toBeUndefined();
    expect(prepareConversationImport).toHaveBeenCalledWith("one", "/srv/import.jsonl");
    expect(switchSession).toHaveBeenCalledWith(target);
    expect(chooseSessionFile).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.resetAllMocks();
  }
});

it("exports to an explicitly entered backend path", async () => {
  setRemoteMode(true);
  const control = createRef<SessionExportControl>();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  vi.mocked(exportConversation).mockResolvedValueOnce("/srv/export.jsonl");
  try {
    await act(async () => root.render(<SessionExport sessionId="session" controlRef={control} />));
    let result!: Promise<void>;
    await act(async () => {
      result = control.current!.show("session", undefined, () => true) as Promise<void>;
    });

    await act(async () => button("Pi JSONL").click());
    await enterPath("/srv/export.jsonl");
    await act(async () => button("Export session").click());
    await expect(result).resolves.toBeUndefined();
    expect(exportConversation).toHaveBeenCalledWith({
      sessionId: "session",
      path: "/srv/export.jsonl",
      format: "jsonl",
      overwrite: false,
    });
    expect(chooseSessionFile).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.resetAllMocks();
  }
});

it("confirms before replacing a backend export and preserves it on cancellation", async () => {
  setRemoteMode(true);
  const control = createRef<SessionExportControl>();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  vi.mocked(exportConversation).mockRejectedValueOnce(
    new HttpError("File already exists.", 409, "export-exists"),
  );
  try {
    await act(async () => root.render(<SessionExport sessionId="session" controlRef={control} />));
    let result!: Promise<void | "canceled">;
    await act(async () => {
      result = control.current!.show("session", undefined, () => true) as Promise<
        void | "canceled"
      >;
    });
    await act(async () => button("HTML").click());
    await enterPath("/srv/export.html");
    await act(async () => button("Export session").click());
    expect(document.body.textContent).toContain("Replace /srv/export.html on the backend?");
    await act(async () => button("Cancel").click());
    await expect(result).resolves.toBe("canceled");
    expect(announceForeground).toHaveBeenCalledWith(
      "Export canceled; the existing file was not changed.",
    );
    expect(exportConversation).toHaveBeenCalledOnce();
    expect(chooseSessionFile).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    setRemoteMode(false);
    vi.resetAllMocks();
  }
});
