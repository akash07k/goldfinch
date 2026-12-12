// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { backendUpdates } from "../../backend/src/server/backend-updates";
import { setRemoteController, setRemoteMode } from "../src/platform/http";
import { BackendUpdateControls } from "../src/settings/updates/backend-update-controls";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => {
  vi.unstubAllGlobals();
  setRemoteMode(false);
  setRemoteController(undefined);
});

it("reconciles another client's channel change before checking", async () => {
  const backend = backendUpdates("1.0.0", true, () => Promise.resolve(Response.json([])));
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, options) => {
      if (typeof input !== "string" || !input.startsWith("/api/backend-updates"))
        throw new Error("Unexpected backend request");
      return backend.request(input.slice("/api/backend-updates".length) || "/", options);
    }),
  );
  setRemoteMode(true);
  setRemoteController("first-client");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BackendUpdateControls />));
    await vi.waitFor(() =>
      expect(container.querySelector("#backend-update-channel")).not.toBeNull(),
    );
    const select = container.querySelector<HTMLSelectElement>("#backend-update-channel")!;
    await act(async () => {
      select.value = "prerelease";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(await (await backend.request("/")).json()).toEqual({
      target: "standalone",
      includePrerelease: true,
    });
    await backend.request("/channel", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goldfinch-controller": "second-client" },
      body: JSON.stringify({ includePrerelease: false }),
    });
    const check = container.querySelector<HTMLButtonElement>("button")!;
    await act(async () => check.click());
    expect(select.value).toBe("stable");
    expect(container.textContent).toContain("Another client changed");
    await act(async () => check.click());
    expect(container.textContent).toContain("No newer matching backend package");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
