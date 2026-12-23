// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { PiSettingsRequest, PiSettingsState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { announceForeground } from "../../feedback/foreground-announcement";
import { PiSettingsDialog } from "./pi-settings-dialog";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function result(
  request: Extract<PiSettingsRequest, { action: "load" }>,
  value: boolean | number,
): PiSettingsState {
  return {
    target: request.target,
    field: request.field,
    ...(request.model ? { model: request.model } : {}),
    globalPath: "C:\\settings.json",
    projectPath: "C:\\project\\.pi\\settings.json",
    projectCwd: "C:\\project",
    projectTrust: true,
    revisions: { global: "one", project: "two" },
    global: { present: false, invalid: false, value: null },
    project: { present: false, invalid: false, value: null },
    effective: { source: "built-in", value },
  };
}

it("keeps navigation available during loads and ignores earlier results", async () => {
  const pending: {
    request: Extract<PiSettingsRequest, { action: "load" }>;
    resolve: (value: Response) => void;
  }[] = [];
  const saves: PiSettingsRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing request body");
      const request = JSON.parse(options.body) as PiSettingsRequest;
      if (request.action === "save") {
        saves.push(request);
        return Promise.resolve(
          Response.json({ status: "saved", application: "reopen", message: "Saved." }),
        );
      }
      return new Promise<Response>((resolve) => pending.push({ request, resolve }));
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const answer = (index: number, value: boolean | number) => {
    const item = pending[index];
    if (!item) throw new Error(`Missing pending request ${index}`);
    item.resolve(Response.json(result(item.request, value)));
  };
  try {
    await act(async () =>
      root.render(<PiSettingsDialog sessionId="session" available desktopAvailable />),
    );
    const open = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Edit Pi settings",
    );
    if (!open) throw new Error("Missing Pi settings button");
    await act(async () => open.click());
    const select = document.querySelector<HTMLSelectElement>("#pi-setting-field");
    const scope = document.querySelector<HTMLSelectElement>("#pi-setting-scope");
    if (!select || !scope) throw new Error("Missing setting selectors");
    expect(unavailable(select)).toBe(false);
    expect(unavailable(scope)).toBe(false);
    select.focus();
    await act(async () => {
      select.value = "compaction.reserveTokens";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.activeElement).toBe(select);
    await act(async () => {
      select.value = "compaction.keepRecentTokens";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(pending.map((item) => item.request.field)).toEqual([
      "compaction.enabled",
      "compaction.reserveTokens",
      "compaction.keepRecentTokens",
    ]);
    await act(async () => answer(2, 20));
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Pi setting loaded.");
    await act(async () => {
      answer(0, true);
      answer(1, 10);
    });
    expect(announceForeground).toHaveBeenCalledTimes(1);
    expect(select.value).toBe("compaction.keepRecentTokens");
    const input = document.querySelector<HTMLInputElement>("#pi-setting-value");
    if (!input) throw new Error("Missing setting input");
    expect(input.value).toBe("20");
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "30", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const save = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "Save setting",
    );
    if (!save) throw new Error("Missing save button");
    await act(async () => save.click());
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      action: "save",
      field: "compaction.keepRecentTokens",
      value: 30,
    });
    await act(async () => answer(3, 30));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("discards a pending response when the selected conversation changes", async () => {
  let request!: Extract<PiSettingsRequest, { action: "load" }>;
  let resolve!: (value: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing request body");
      request = JSON.parse(options.body) as Extract<PiSettingsRequest, { action: "load" }>;
      return new Promise<Response>((done) => {
        resolve = done;
      });
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<PiSettingsDialog sessionId="first" available desktopAvailable />),
    );
    const open = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Edit Pi settings",
    );
    if (!open) throw new Error("Missing Pi settings button");
    await act(async () => open.click());
    await act(async () =>
      root.render(<PiSettingsDialog sessionId="second" available desktopAvailable />),
    );
    await act(async () => resolve(Response.json(result(request, true))));
    expect(document.querySelector("#pi-setting-value")).toBeNull();
    expect(document.body.textContent).toContain("The selected conversation changed.");
    expect(document.body.textContent).not.toContain("Loading Pi setting...");
    const save = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === "Save setting",
    );
    expect(save?.getAttribute("aria-disabled")).toBe("true");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("explains a load interrupted by a disconnect", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<PiSettingsDialog available desktopAvailable />));
    const open = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Edit Pi settings",
    );
    if (!open) throw new Error("Missing Pi settings button");
    await act(async () => open.click());
    await act(async () => root.render(<PiSettingsDialog available={false} desktopAvailable />));
    expect(document.body.textContent).toContain(
      "Connection changed. Reload the setting before continuing.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("rejects a response for a different setting", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing request body");
      const request = JSON.parse(options.body) as Extract<PiSettingsRequest, { action: "load" }>;
      return Promise.resolve(
        Response.json({ ...result(request, true), field: "compaction.reserveTokens" }),
      );
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<PiSettingsDialog available desktopAvailable />));
    const open = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Edit Pi settings",
    );
    if (!open) throw new Error("Missing Pi settings button");
    await act(async () => open.click());
    expect(document.body.textContent).toContain("Pi returned a different setting.");
    expect(document.querySelector("#pi-setting-value")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it("does not announce success for an obsolete explicit model load", async () => {
  const pending: {
    request: Extract<PiSettingsRequest, { action: "load" }>;
    resolve: (value: Response) => void;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing request body");
      const request = JSON.parse(options.body) as Extract<PiSettingsRequest, { action: "load" }>;
      return new Promise<Response>((resolve) => pending.push({ request, resolve }));
    }),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const button = (text: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent === text,
    );
    if (!found) throw new Error(`Missing button: ${text}`);
    return found;
  };
  try {
    await act(async () => root.render(<PiSettingsDialog available desktopAvailable />));
    await act(async () => button("Edit Pi settings").click());
    const select = document.querySelector<HTMLSelectElement>("#pi-setting-field");
    if (!select) throw new Error("Missing setting selector");
    await act(async () => {
      select.value = "compaction.model.reserveTokens";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const model = document.querySelector<HTMLInputElement>("#pi-setting-model");
    if (!model) throw new Error("Missing model key");
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "local/model", model);
      model.dispatchEvent(new Event("input", { bubbles: true }));
    });
    vi.mocked(announceForeground).mockClear();
    await act(async () => button("Load model setting").click());
    await act(async () => {
      select.value = "compaction.enabled";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(pending).toHaveLength(3);
    await act(async () => pending[1]!.resolve(Response.json(result(pending[1]!.request, 123))));
    expect(announceForeground).not.toHaveBeenCalledWith("Model setting loaded.");
    await act(async () => pending[2]!.resolve(Response.json(result(pending[2]!.request, true))));
    expect(select.value).toBe("compaction.enabled");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it.each(["button", "Escape"] as const)(
  "closes during a pending read with %s and ignores its result after reopening",
  async (method) => {
    const pending: {
      request: Extract<PiSettingsRequest, { action: "load" }>;
      resolve: (value: Response) => void;
    }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, options: RequestInit) => {
        if (typeof options.body !== "string") throw new Error("Missing request body");
        const request = JSON.parse(options.body) as Extract<PiSettingsRequest, { action: "load" }>;
        return new Promise<Response>((resolve) => pending.push({ request, resolve }));
      }),
    );
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const button = (text: string) => {
      const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
        (item) => item.textContent === text,
      );
      if (!found) throw new Error(`Missing button: ${text}`);
      return found;
    };
    try {
      await act(async () => root.render(<PiSettingsDialog available desktopAvailable />));
      await act(async () => button("Edit Pi settings").click());
      if (method === "button") {
        expect(unavailable(button("Close Pi settings"))).toBe(false);
        await act(async () => button("Close Pi settings").click());
      } else {
        await act(async () =>
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          ),
        );
      }
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await act(async () => button("Edit Pi settings").click());
      expect(pending).toHaveLength(2);
      await act(async () => pending[0]!.resolve(Response.json(result(pending[0]!.request, false))));
      expect(document.querySelector("#pi-setting-value")).toBeNull();
      await act(async () => pending[1]!.resolve(Response.json(result(pending[1]!.request, true))));
      expect(document.querySelector<HTMLSelectElement>("#pi-setting-value")?.value).toBe("true");
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  },
);
