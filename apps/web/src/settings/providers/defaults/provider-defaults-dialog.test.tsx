// @vitest-environment happy-dom
import { act } from "react";
import type { ProviderDefaultsState } from "contracts";
import { expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../../test-support/unavailable";
import { installQuitDraftBridge } from "../../../platform/quit-draft";
import {
  announceForeground,
  button,
  click,
  fixture,
  input,
  select,
  selectCatalog,
  state,
  toastForeground,
} from "./provider-defaults.fixture";

const describedBy = (element: Element | null) =>
  element
    ?.getAttribute("aria-describedby")
    ?.split(" ")
    .map((id) => document.getElementById(id)?.textContent);

it("chooses catalog defaults with labeled native selectors while retaining manual IDs", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit default model");
    expect(document.querySelector('label[for="defaults-providers"]')?.textContent).toContain(
      "Choose provider from catalog",
    );
    expect(document.querySelector('label[for="defaults-models"]')?.textContent).toContain(
      "Choose model from catalog",
    );
    expect(unavailable(document.querySelector<HTMLSelectElement>("#defaults-models"))).toBe(true);
    await selectCatalog("defaults-providers", "local");
    expect(document.querySelector<HTMLInputElement>("#defaults-provider")?.value).toBe("local");
    expect(document.querySelector<HTMLSelectElement>("#defaults-providers")?.value).toBe("local");
    expect(unavailable(document.querySelector<HTMLSelectElement>("#defaults-models"))).toBe(false);
    await selectCatalog("defaults-models", "model");
    expect(document.querySelector<HTMLInputElement>("#defaults-model")?.value).toBe("model");
    expect(document.querySelector<HTMLSelectElement>("#defaults-models")?.value).toBe("model");
    await click("Save default");
    expect(app.requests.find((request) => request.action === "save")).toMatchObject({
      pair: { provider: "local", model: "model" },
    });
    await input("defaults-provider", "manual-provider");
    await input("defaults-model", "manual-model");
    expect(unavailable(document.querySelector<HTMLSelectElement>("#defaults-models"))).toBe(true);
    await click("Save default");
    expect(app.requests.filter((request) => request.action === "save").at(-1)).toMatchObject({
      pair: { provider: "manual-provider", model: "manual-model" },
    });
  } finally {
    await app.dispose();
  }
});

it("qualifies model availability when the setup catalog is incomplete", async () => {
  const app = fixture();
  app.onLoad((target) => {
    const loaded = state(target);
    loaded.models[0].available = false;
    return loaded;
  });
  try {
    await app.render();
    await click("Edit default model");
    await selectCatalog("defaults-providers", "local");
    expect(document.querySelector('#defaults-models option[value="model"]')?.textContent).toContain(
      "unavailable in setup catalog",
    );
  } finally {
    await app.dispose();
  }
});

it("opens globally without a session and resets a previous folder context on reopen", async () => {
  const app = fixture();
  try {
    await app.render();
    await click("Edit default model");
    expect(app.requests[0]).toEqual({ action: "load", target: { scope: "global" } });
    expect(document.body.textContent).toContain("Saved global default");
    expect(document.querySelector("#defaults-provider")?.getAttribute("aria-describedby")).toBe(
      "defaults-provider-description",
    );
    expect(document.querySelector("#defaults-model")?.getAttribute("aria-describedby")).toBe(
      "defaults-model-description",
    );
    vi.mocked(announceForeground).mockClear();
    await click("Choose project folder");
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
      "Project folder selected. Defaults loaded.",
    );
    expect(app.requests.at(-1)).toEqual({
      action: "load",
      target: { scope: "project", project: { kind: "folder", cwd: "C:\\chosen" } },
    });
    await click("Close defaults");
    await app.render("session-1");
    await click("Edit default model");
    expect(app.requests.at(-1)).toEqual({
      action: "load",
      target: { scope: "global", project: { kind: "selected", sessionId: "session-1" } },
    });
    await select("selected");
    expect(announceForeground).toHaveBeenLastCalledWith("Pi defaults loaded.");
    expect(app.requests.at(-1)).toEqual({
      action: "load",
      target: { scope: "project", project: { kind: "selected", sessionId: "session-1" } },
    });
    await app.render("session-2");
    expect(document.body.textContent).toContain("The selected conversation changed.");
  } finally {
    await app.dispose();
  }
});

it("keeps reload focus during a refresh without stealing focus afterward", async () => {
  const app = fixture();
  let finish: ((value: ProviderDefaultsState) => void) | undefined;
  try {
    await app.render();
    await click("Edit default model");
    app.onLoad(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const reload = button("Reload defaults");
    reload.focus();
    await click("Reload defaults");
    expect(document.activeElement).toBe(reload);
    expect(reload.getAttribute("aria-disabled")).toBe("true");
    const title = document.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    title?.focus();
    await act(async () => finish?.(state({ scope: "global" })));
    expect(document.activeElement).toBe(title);
    expect(document.body.textContent).toContain("Pi defaults reloaded.");
  } finally {
    await app.dispose();
  }
});

it("confirms clearing the chosen project's default without changing the global settings", async () => {
  const app = fixture();
  let cleared = false;
  app.onLoad((target) => {
    const loaded = state(target);
    if (target.scope === "project" && !cleared) {
      loaded.project = {
        provider: { value: "local", source: "project", invalid: false },
        model: { value: "model", source: "project", invalid: false },
      };
    }
    return loaded;
  });
  app.onSave(async () => {
    cleared = true;
    return Response.json({ status: "saved" });
  });
  try {
    await app.render();
    await click("Edit default model");
    await click("Choose project folder");
    await click("Clear saved default");
    expect(app.requests.filter((r) => r.action === "save")).toHaveLength(0);
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(describedBy(document.activeElement)).toEqual([
      "Clear the saved default?",
      expect.stringContaining("removes the provider and model from project settings"),
    ]);
    await click("Clear default");
    expect(app.requests.find((r) => r.action === "save")).toMatchObject({
      target: { scope: "project", project: { kind: "folder", cwd: "C:\\chosen" } },
      pair: null,
      scopeChoice: "keep",
      revisions: { global: "one", project: "two" },
    });
    expect(document.body.textContent).toContain("Saved default cleared.");
    expect(document.querySelector<HTMLInputElement>("#defaults-provider")?.value).toBe("");
  } finally {
    await app.dispose();
  }
});

it.each(["include", "keep"] as const)(
  "asks before changing scope and saves the %s choice",
  async (choice) => {
    const app = fixture();
    try {
      app.onSave(async () =>
        Response.json({
          status:
            app.requests.filter((r) => r.action === "save").length === 1
              ? "scope-confirmation-required"
              : "saved",
        }),
      );
      await app.render();
      await click("Edit default model");
      await input("defaults-provider", "local");
      await input("defaults-model", "model");
      await click("Save default");
      expect(document.activeElement?.textContent).toBe("Cancel");
      expect(describedBy(document.activeElement)?.[0]).toBe("Update the enabled-model scope?");
      await click(choice === "include" ? "Update scope and save" : "Save without changing scope");
      expect(
        app.requests
          .filter((r) => r.action === "save")
          .map((r) => r.action === "save" && r.scopeChoice),
      ).toEqual(["ask", choice]);
      expect(document.body.textContent).toContain(
        choice === "keep" ? "may not be used" : "future conversations",
      );
    } finally {
      await app.dispose();
    }
  },
);

it("keeps a confirmation open during a pending save despite Escape", async () => {
  const app = fixture();
  let finish: ((value: Response) => void) | undefined;
  try {
    app.onSave(() =>
      app.requests.filter((r) => r.action === "save").length === 1
        ? Promise.resolve(Response.json({ status: "scope-unavailable" }))
        : new Promise((resolve) => {
            finish = resolve;
          }),
    );
    await app.render();
    await click("Edit default model");
    await input("defaults-provider", "local");
    await input("defaults-model", "model");
    button("Save default").focus();
    await click("Save default");
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(describedBy(document.activeElement)?.[0]).toBe("Save without checking the scope?");
    expect(document.body.textContent).toContain("Open a matching project conversation");
    expect(document.body.textContent).toContain("If enabledModels is invalid");
    await click("Save without changing scope");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
    expect(document.body.textContent).toContain("Save without checking the scope?");
    const title = document.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    title?.focus();
    await act(async () => finish?.(Response.json({ status: "saved" })));
    expect(document.body.textContent).toContain("Default saved");
    expect(document.activeElement).toBe(title);
  } finally {
    await app.dispose();
  }
});

it("does not steal focus when a confirmation save fails after focus moves", async () => {
  const app = fixture();
  let finish: ((value: Response) => void) | undefined;
  try {
    app.onSave(() =>
      app.requests.filter((r) => r.action === "save").length === 1
        ? Promise.resolve(Response.json({ status: "scope-unavailable" }))
        : new Promise((resolve) => {
            finish = resolve;
          }),
    );
    await app.render();
    await click("Edit default model");
    await input("defaults-provider", "local");
    await input("defaults-model", "model");
    button("Save default").focus();
    await click("Save default");
    await click("Save without changing scope");
    const title = document.querySelector<HTMLElement>('[data-slot="dialog-title"]');
    title?.focus();
    await act(async () =>
      finish?.(
        Response.json(
          { error: { code: "provider-defaults-invalid", message: "Invalid defaults." } },
          { status: 400 },
        ),
      ),
    );
    expect(document.body.textContent).toContain("Invalid defaults.");
    expect(document.activeElement).toBe(title);
  } finally {
    await app.dispose();
  }
});

it.each(["conflict", "connection"])(
  "preserves drafts on %s and blocks quitting",
  async (failure) => {
    const app = fixture();
    const reply = vi.fn().mockResolvedValue(undefined);
    const removeBridge = installQuitDraftBridge(reply);
    try {
      app.onSave(() =>
        failure === "conflict"
          ? Promise.resolve(
              Response.json(
                { error: { code: "provider-defaults-conflict", message: "Settings changed." } },
                { status: 409 },
              ),
            )
          : Promise.reject(new Error("Connection lost.")),
      );
      await app.render(undefined, false);
      await click("Edit default model");
      expect(unavailable(button("Choose project folder"))).toBe(true);
      await input("defaults-provider", "local");
      await input("defaults-model", "model");
      await click("Save default");
      expect(document.querySelector<HTMLInputElement>("#defaults-model")?.value).toBe("model");
      expect(unavailable(button("Save default"))).toBe(true);
      expect(document.body.textContent).toContain(
        failure === "conflict" ? "Settings changed." : "outcome is unconfirmed",
      );
      if (failure === "conflict") {
        expect(toastForeground).toHaveBeenCalledWith("Settings changed.", "error");
        expect(announceForeground).not.toHaveBeenCalledWith("Settings changed.");
      }
      await act(async () =>
        window.dispatchEvent(
          new CustomEvent("goldfinch:prepare-quit", { detail: "quit-defaults" }),
        ),
      );
      expect(reply).toHaveBeenCalledWith(
        "quit-defaults",
        "Save or discard the provider default draft before quitting.",
        [],
      );
      window.dispatchEvent(new CustomEvent("goldfinch:release-quit", { detail: "quit-defaults" }));
      const close = button("Close defaults");
      close.focus();
      await click("Close defaults");
      await click("Keep editing");
      expect(document.querySelector<HTMLInputElement>("#defaults-model")?.value).toBe("model");
      expect(document.activeElement).toBe(close);
    } finally {
      removeBridge();
      await app.dispose();
    }
  },
);

it("allows global-only editing when the selected project's settings cannot be read", async () => {
  const app = fixture();
  app.onLoad((target) => {
    if (target.project) throw new Error("Project settings contain invalid JSON.");
    return state(target);
  });
  try {
    await app.render("session-1");
    await click("Edit default model");
    expect(document.body.textContent).toContain("Project settings contain invalid JSON.");
    await click("Edit global defaults without project context");
    expect(app.requests.at(-1)).toEqual({ action: "load", target: { scope: "global" } });
    expect(document.body.textContent).toContain("Project settings were not checked");
    await input("defaults-provider", "local");
    await input("defaults-model", "model");
    await click("Save default");
    expect(app.requests.find((request) => request.action === "save")?.target).toEqual({
      scope: "global",
    });
    await click("Reload defaults");
    expect(app.requests.at(-1)).toEqual({ action: "load", target: { scope: "global" } });
  } finally {
    await app.dispose();
  }
});

it.each(["button", "Escape"] as const)(
  "closes a pending read with %s and ignores its late result after reopening",
  async (method) => {
    const app = fixture();
    const pending: ((value: ProviderDefaultsState) => void)[] = [];
    app.onLoad(() => new Promise((resolve) => pending.push(resolve)));
    try {
      await app.render();
      await click("Edit default model");
      if (method === "button") {
        expect(unavailable(button("Close defaults"))).toBe(false);
        await click("Close defaults");
      } else {
        await act(async () =>
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
          ),
        );
      }
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await click("Edit default model");
      expect(pending).toHaveLength(2);
      const current = state({ scope: "global" });
      current.global = {
        ...current.global,
        provider: { ...current.global.provider, value: "current" },
      };
      const obsolete = state({ scope: "global" });
      obsolete.global = {
        ...obsolete.global,
        provider: { ...obsolete.global.provider, value: "old" },
      };
      if (method === "button") {
        await act(async () => pending[0]!(obsolete));
        expect(document.querySelector("#defaults-provider")).toBeNull();
        expect(document.body.textContent).toContain("Loading defaults...");
        await act(async () => pending[1]!(current));
      } else {
        await act(async () => pending[1]!(current));
        await act(async () => pending[0]!(obsolete));
      }
      expect(document.querySelector<HTMLInputElement>("#defaults-provider")?.value).toBe("current");
    } finally {
      await app.dispose();
    }
  },
);

it("discards a pending read when its selected conversation changes", async () => {
  const app = fixture();
  const pending: ((value: ProviderDefaultsState) => void)[] = [];
  app.onLoad(() => new Promise((resolve) => pending.push(resolve)));
  try {
    await app.render("first");
    await click("Edit default model");
    await app.render("second");
    expect(document.body.textContent).toContain("The selected conversation changed.");
    await click("Retry");
    await act(async () =>
      pending[0]!(state({ scope: "global", project: { kind: "selected", sessionId: "first" } })),
    );
    expect(document.querySelector("#defaults-provider")).toBeNull();
    await act(async () =>
      pending[1]!(state({ scope: "global", project: { kind: "selected", sessionId: "second" } })),
    );
    expect(document.querySelector("#defaults-provider")).toBeTruthy();
    expect(document.body.textContent).not.toContain("The selected conversation changed.");
  } finally {
    await app.dispose();
  }
});

it("ignores a read interrupted by disconnection and allows a retry", async () => {
  const app = fixture();
  const pending: ((value: ProviderDefaultsState) => void)[] = [];
  app.onLoad(() => new Promise((resolve) => pending.push(resolve)));
  try {
    await app.render();
    await click("Edit default model");
    await app.render(undefined, true, false);
    expect(document.body.textContent).toContain("Connection changed.");
    await app.render();
    const retry = [...document.querySelectorAll("button")].find(
      (item) => item.textContent === "Retry",
    )!;
    retry.focus();
    await click("Retry");
    expect(document.activeElement).toBe(retry);
    await act(async () => pending[0]!(state({ scope: "global" })));
    expect(document.querySelector("#defaults-provider")).toBeNull();
    await act(async () => pending[1]!(state({ scope: "global" })));
    expect(document.querySelector("#defaults-provider")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Default provider and model");
  } finally {
    await app.dispose();
  }
});

it("keeps the editor open while a save and its reload are pending", async () => {
  const app = fixture();
  let finishSave!: (value: Response) => void;
  let finishReload!: (value: ProviderDefaultsState) => void;
  try {
    await app.render();
    await click("Edit default model");
    await input("defaults-provider", "local");
    await input("defaults-model", "model");
    app.onSave(() => new Promise((resolve) => (finishSave = resolve)));
    app.onLoad(() => new Promise((resolve) => (finishReload = resolve)));
    await click("Save default");
    expect(unavailable(button("Close defaults"))).toBe(true);
    await act(async () => finishSave(Response.json({ status: "saved" })));
    expect(unavailable(button("Close defaults"))).toBe(true);
    await act(async () => finishReload(state({ scope: "global" })));
    expect(unavailable(button("Close defaults"))).toBe(false);
  } finally {
    await app.dispose();
  }
});

it("keeps the scope selector usable while loading and lets a newer choice win", async () => {
  const app = fixture();
  const pending: (() => void)[] = [];
  try {
    await app.render("session-1");
    await click("Edit default model");
    app.onLoad((target) => new Promise((resolve) => pending.push(() => resolve(state(target)))));
    const scope = document.querySelector<HTMLSelectElement>("#defaults-scope")!;
    await select("selected");
    expect(unavailable(scope)).toBe(false);
    expect(scope.value).toBe("selected");
    await select("global");
    expect(scope.value).toBe("global");
    await act(async () => pending[1]!());
    await act(async () => pending[0]!());
    expect(scope.value).toBe("global");
    expect(document.body.textContent).toContain("Saved global default");
  } finally {
    await app.dispose();
  }
});
