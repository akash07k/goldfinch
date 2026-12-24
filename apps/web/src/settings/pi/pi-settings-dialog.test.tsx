// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { PiSettingsRequest, PiSettingsState } from "contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { setRemoteController, setRemoteMode } from "../../platform/http";
import { chooseWorkingDirectory } from "../../platform/platform";
import { PiSettingsDialog } from "./pi-settings-dialog";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../platform/platform", () => ({
  chooseWorkingDirectory: vi.fn().mockResolvedValue("C:\\chosen"),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

async function click(name: string) {
  await act(async () => button(name).click());
}

async function change(id: string, value: string) {
  const element = document.querySelector<
    HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
  >(`#${id}`);
  if (!element) throw new Error(`Missing field ${id}`);
  await act(async () => {
    const prototype =
      element instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : element instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    Reflect.set(prototype, "value", value, element);
    element.dispatchEvent(
      new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
}

function fixture() {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const requests: PiSettingsRequest[] = [];
  let conflict = false;
  let saveFailure: "rejected" | "uncertain" | undefined;
  let loadFailure = false;
  let loadGate: Promise<void> | undefined;
  let slot: PiSettingsState["global"] = { present: false, invalid: false, value: null };
  let unresolved = false;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing request");
      const request = JSON.parse(options.body) as PiSettingsRequest;
      requests.push(request);
      if (request.action === "save") {
        if (saveFailure) {
          const failure = saveFailure;
          saveFailure = undefined;
          return Response.json(
            failure === "rejected"
              ? {
                  error: {
                    code: "pi-settings-rejected",
                    message: "Another change is in progress.",
                  },
                }
              : { error: { code: "pi-settings-failed", message: "Cannot access Pi settings." } },
            { status: failure === "rejected" ? 409 : 503 },
          );
        }
        if (conflict)
          return Response.json(
            { error: { code: "pi-settings-conflict", message: "Settings changed." } },
            { status: 409 },
          );
        return Response.json({
          status: "saved",
          application: "reopen",
          message: "Saved. Reopen this conversation.",
        });
      }
      if (loadFailure)
        return Response.json(
          { error: { code: "pi-settings-conflict", message: "Cannot reload." } },
          { status: 409 },
        );
      if (loadGate) {
        const gate = loadGate;
        loadGate = undefined;
        await gate;
      }
      const state: PiSettingsState = {
        target: request.target,
        field: request.field,
        ...(request.model ? { model: request.model } : {}),
        globalPath: "C:\\settings.json",
        projectPath: request.target.project ? "C:\\project\\.pi\\settings.json" : null,
        projectCwd: request.target.project ? "C:\\project" : null,
        projectTrust: request.target.project ? true : null,
        revisions: { global: "one", project: request.target.project ? "two" : null },
        global: slot,
        project: request.target.project ? slot : null,
        effective: unresolved
          ? null
          : { source: "built-in", value: request.field === "compaction.enabled" },
      };
      return Response.json(state);
    }),
  );
  return {
    requests,
    setConflict: () => {
      conflict = true;
    },
    failNextSave: (failure: "rejected" | "uncertain") => {
      saveFailure = failure;
    },
    failLoads: () => {
      loadFailure = true;
    },
    holdNextLoad: () => {
      let release!: () => void;
      loadGate = new Promise((resolve) => (release = resolve));
      return release;
    },
    setSaved: (value: PiSettingsState["global"]) => {
      slot = value;
    },
    setUnresolved: () => {
      unresolved = true;
    },
    render: async (sessionId = "session-a", desktopAvailable = true) =>
      act(async () =>
        root.render(
          <PiSettingsDialog sessionId={sessionId} available desktopAvailable={desktopAvailable} />,
        ),
      ),
    dispose: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

afterEach(() => {
  setRemoteMode(false);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("loads project settings from a backend folder in the browser", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  const app = fixture();
  try {
    await app.render("session-a", false);
    await click("Edit Pi settings");
    await change("pi-backend-project-folder", "/srv/project");
    await click("Use backend project folder");
    expect(app.requests.at(-1)).toMatchObject({
      action: "load",
      target: { scope: "project", project: { kind: "folder", cwd: "/srv/project" } },
    });
    expect(chooseWorkingDirectory).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Chosen folder: /srv/project");
  } finally {
    await app.dispose();
  }
});

it("does not apply a backend-folder response from an expired controller", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  const app = fixture();
  try {
    await app.render("session-a", false);
    await click("Edit Pi settings");
    const release = app.holdNextLoad();
    await change("pi-backend-project-folder", "/srv/project");
    await click("Use backend project folder");
    setRemoteController(undefined);
    setRemoteController("second");
    await act(async () => release());
    expect(document.body.textContent).toContain("The connection changed.");
    expect(button("Save setting").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await app.dispose();
  }
});

it("keeps the previous selection blocked if reloading the new conversation fails", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit Pi settings");
    await app.render("session-b");
    app.failLoads();
    await click("Reload setting");
    expect(document.body.textContent).toContain("The selected conversation changed.");
    expect(button("Save setting").getAttribute("aria-disabled")).toBe("true");
    expect(document.body.textContent).toContain("Cannot reload.");
    expect(toastForeground).toHaveBeenCalledWith("Cannot reload.", "error");
    expect(announceForeground).not.toHaveBeenCalledWith("Cannot reload.");
  } finally {
    await app.dispose();
  }
});

it("offers grouped settings and model-specific project editing", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit Pi settings");
    expect(document.querySelector('label[for="pi-setting-field"]')?.textContent).toBe("Pi setting");
    expect(document.querySelectorAll("#pi-setting-field optgroup").length).toBeGreaterThan(5);
    await change("pi-setting-scope", "selected");
    await change("pi-setting-field", "compaction.model.reserveTokens");
    await change("pi-setting-model", "local/model");
    await click("Load model setting");
    await change("pi-setting-value", "40");
    await click("Save setting");
    expect(app.requests.find((item) => item.action === "save")).toMatchObject({
      target: { scope: "project", project: { kind: "selected", sessionId: "session-a" } },
      field: "compaction.model.reserveTokens",
      model: "local/model",
      value: 40,
    });
    expect(document.body.textContent).toContain("Saved. Reopen this conversation.");
  } finally {
    await app.dispose();
  }
});

it("announces an explicitly loaded or reloaded model setting", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-field", "compaction.model.reserveTokens");
    await change("pi-setting-model", "local/model");
    vi.mocked(announceForeground).mockClear();
    await click("Load model setting");
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Model setting loaded.");
    await click("Reload setting");
    expect(announceForeground).toHaveBeenLastCalledWith("Pi setting reloaded.");
  } finally {
    await app.dispose();
  }
});

it.each([false, true])(
  "announces a chosen project folder with model key needed: %s",
  async (needsModel) => {
    const app = fixture();
    try {
      await app.render();
      await click("Edit Pi settings");
      if (needsModel) await change("pi-setting-field", "compaction.model.reserveTokens");
      vi.mocked(announceForeground).mockClear();
      const browse = [...document.querySelectorAll("button")].find(
        (item) => item.textContent === "Choose project folder",
      );
      if (!browse) throw new Error("Missing project folder chooser");
      expect(browse.getAttribute("aria-keyshortcuts")).toBe("Alt+B");
      await act(async () =>
        browse.dispatchEvent(
          new KeyboardEvent("keydown", { key: "b", altKey: true, bubbles: true, cancelable: true }),
        ),
      );
      expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
        needsModel
          ? "Project folder selected. Enter a model key to load its setting."
          : "Project folder selected. Pi setting loaded.",
      );
    } finally {
      await app.dispose();
    }
  },
);

it.each([false, true])(
  "marks an empty value invalid only when the saved value is invalid: %s",
  async (invalid) => {
    const app = fixture();
    app.setUnresolved();
    if (invalid) app.setSaved({ present: true, invalid: true, value: null });
    try {
      await app.render();
      await click("Edit Pi settings");
      const input = document.querySelector("#pi-setting-value");
      expect(input?.getAttribute("aria-invalid")).toBe(invalid ? "true" : null);
      expect(button("Save setting").getAttribute("aria-disabled")).toBe("true");
    } finally {
      await app.dispose();
    }
  },
);

it("allows clearing a legacy-only steering value returned by Pi", async () => {
  const app = fixture();
  app.setSaved({ present: true, invalid: false, value: "all" });
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-field", "steeringMode");
    expect(button("Clear saved setting").getAttribute("aria-disabled")).not.toBe("true");
    await click("Clear saved setting");
    expect(app.requests.find((item) => item.action === "save")).toMatchObject({
      field: "steeringMode",
      value: null,
    });
  } finally {
    await app.dispose();
  }
});

it("retains a draft after conflicts and asks before discarding it", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-value", "false");
    app.setConflict();
    await click("Save setting");
    expect(document.body.textContent).toContain("Settings changed.");
    expect(document.querySelector<HTMLSelectElement>("#pi-setting-value")?.value).toBe("false");
    expect(button("Save setting").getAttribute("aria-disabled")).toBe("true");
    await click("Reload setting");
    expect(document.body.textContent).toContain("Discard the unsaved Pi settings draft?");
    await click("Keep editing");
    expect(document.querySelector<HTMLSelectElement>("#pi-setting-value")?.value).toBe("false");
    await click("Close Pi settings");
    expect(document.body.textContent).toContain("Discard the unsaved Pi settings draft?");
  } finally {
    await app.dispose();
  }
});

it("retains the draft after a rejected save and permits retry", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-value", "false");
    button("Revert draft").focus();
    await click("Revert draft");
    expect(announceForeground).toHaveBeenCalledWith("Draft reverted.");
    expect(document.activeElement).toBe(document.getElementById("pi-setting-value"));
    await change("pi-setting-value", "false");
    app.failNextSave("rejected");
    await click("Save setting");
    expect(document.body.textContent).toContain("Another change is in progress.");
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Another change is in progress.",
      "error",
    );
    expect(announceForeground).not.toHaveBeenCalledWith("Another change is in progress.");
    expect(document.querySelector<HTMLSelectElement>("#pi-setting-value")?.value).toBe("false");
    expect(button("Save setting").getAttribute("aria-disabled")).not.toBe("true");
    await click("Save setting");
    expect(app.requests.filter((item) => item.action === "save")).toHaveLength(2);
    expect(document.body.textContent).toContain("Saved. Reopen this conversation.");
    expect(announceForeground).toHaveBeenCalledWith("Saved. Reopen this conversation.");
  } finally {
    await app.dispose();
  }
});

it("moves focus into discard confirmation and restores it on cancel", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-value", "false");
    button("Close Pi settings").focus();
    await click("Close Pi settings");
    expect(document.activeElement).toBe(button("Keep editing"));
    expect(
      button("Keep editing")
        .getAttribute("aria-describedby")!
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" "),
    ).toContain("Discard the unsaved Pi settings draft?");
    await click("Keep editing");
    expect(document.activeElement).toBe(button("Close Pi settings"));
  } finally {
    await app.dispose();
  }
});

it("requires a reload after an uncertain save without discarding the draft", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-value", "false");
    app.failNextSave("uncertain");
    await click("Save setting");
    expect(document.body.textContent).toContain("outcome is unconfirmed");
    expect(document.querySelector<HTMLSelectElement>("#pi-setting-value")?.value).toBe("false");
    expect(button("Save setting").getAttribute("aria-disabled")).toBe("true");
    await click("Reload setting");
    expect(document.body.textContent).toContain("Discard the unsaved Pi settings draft?");
  } finally {
    await app.dispose();
  }
});

it("confirms before clearing a saved value with an unsaved draft", async () => {
  const app = fixture();
  app.setSaved({ present: true, invalid: false, value: true });
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-value", "false");
    await click("Clear saved setting");
    expect(document.body.textContent).toContain("Clear the saved setting and discard the draft?");
    await click("Cancel");
    expect(document.querySelector<HTMLSelectElement>("#pi-setting-value")?.value).toBe("false");
    await click("Clear saved setting");
    await click("Clear setting");
    expect(app.requests.find((item) => item.action === "save")).toMatchObject({ value: null });
  } finally {
    await app.dispose();
  }
});

it("asks before clearing a saved resource list", async () => {
  const app = fixture();
  app.setSaved({ present: true, invalid: false, value: ["skills/one"] });
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-field", "skills");
    await click("Clear saved setting");
    expect(document.body.textContent).toContain("Clear the saved skill paths?");
    expect(document.activeElement).toBe(button("Cancel"));
    expect(app.requests.find((item) => item.action === "save")).toBeUndefined();
    await click("Cancel");
    await click("Clear saved setting");
    await click("Clear setting");
    expect(app.requests.find((item) => item.action === "save")).toMatchObject({
      field: "skills",
      value: null,
    });
  } finally {
    await app.dispose();
  }
});

it("explains global-only cache warming and prevents project saves", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit Pi settings");
    await change("pi-setting-scope", "selected");
    await change("pi-setting-field", "cacheWarming");
    expect(document.body.textContent).toContain("additional paid requests");
    expect(document.body.textContent).toContain("only be saved globally");
    expect(button("Save setting").getAttribute("aria-disabled")).toBe("true");
  } finally {
    await app.dispose();
  }
});
