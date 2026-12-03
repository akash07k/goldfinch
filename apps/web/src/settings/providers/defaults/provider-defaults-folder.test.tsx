// @vitest-environment happy-dom
import { act } from "react";
import type { ProviderDefaultsState } from "contracts";
import { expect, it } from "vite-plus/test";
import { setRemoteController, setRemoteMode } from "../../../platform/http";
import { chooseWorkingDirectory, click, fixture, input, state } from "./provider-defaults.fixture";

it("loads provider defaults for an entered backend project folder", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  const app = fixture();
  try {
    await app.render(undefined, false);
    await click("Edit default model");
    await input("defaults-backend-project-folder", "/srv/project");
    await click("Use backend project folder");
    expect(app.requests.at(-1)).toEqual({
      action: "load",
      target: { scope: "project", project: { kind: "folder", cwd: "/srv/project" } },
    });
    expect(chooseWorkingDirectory).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Chosen folder: /srv/project");
  } finally {
    await app.dispose();
  }
});

it("does not keep another project writable after a backend folder fails to load", async () => {
  setRemoteMode(true);
  setRemoteController("controller");
  const app = fixture();
  app.onLoad((target) => {
    if (target.project?.kind === "folder" && target.project.cwd === "/missing")
      throw new Error("Cannot load /missing");
    return state(target);
  });
  try {
    await app.render(undefined, false);
    await click("Edit default model");
    await input("defaults-backend-project-folder", "/first");
    await click("Use backend project folder");
    expect(document.body.textContent).toContain("Chosen folder: /first");
    await input("defaults-backend-project-folder", "/missing");
    await click("Use backend project folder");
    expect(document.body.textContent).toContain("Cannot load /missing");
    expect(document.body.textContent).not.toContain("Chosen folder: /missing");
    expect(
      [...document.querySelectorAll("button")].some((item) => item.textContent === "Save default"),
    ).toBe(false);
    expect(app.requests.filter((request) => request.action === "save")).toHaveLength(0);
    await click("Retry");
    await input("defaults-backend-project-folder", "/second");
    await click("Use backend project folder");
    expect(document.body.textContent).toContain("Chosen folder: /second");
  } finally {
    await app.dispose();
  }
});

it("discards a folder response received under a replacement controller", async () => {
  setRemoteMode(true);
  setRemoteController("first");
  const app = fixture();
  let resolve!: (value: ProviderDefaultsState) => void;
  app.onLoad((target) =>
    target.project?.kind === "folder"
      ? new Promise((done) => {
          resolve = done;
        })
      : state(target),
  );
  try {
    await app.render(undefined, false);
    await click("Edit default model");
    await input("defaults-backend-project-folder", "/project");
    await click("Use backend project folder");
    setRemoteController(undefined);
    setRemoteController("second");
    await act(async () =>
      resolve(state({ scope: "project", project: { kind: "folder", cwd: "/project" } })),
    );
    expect(document.body.textContent).toContain("The connection changed.");
    expect(document.body.textContent).not.toContain("Chosen folder: /project");
    expect(
      [...document.querySelectorAll("button")].some((item) => item.textContent === "Save default"),
    ).toBe(false);
  } finally {
    await app.dispose();
  }
});
