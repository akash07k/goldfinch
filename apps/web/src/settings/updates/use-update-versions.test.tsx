// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { hasDesktop } from "../../platform/platform";
import { useUpdateVersions } from "./use-update-versions";

vi.mock("../../platform/platform", () => ({
  hasDesktop: vi.fn().mockReturnValue(false),
  desktopVersion: vi.fn(),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.mocked(hasDesktop).mockReturnValue(false));

function Client({ name }: { name: string }) {
  const { browserReloadNeeded, observeBackend } = useUpdateVersions(false);
  useEffect(() => observeBackend("1"), [observeBackend]);
  return (
    <div data-client={name}>
      <button type="button" onClick={() => observeBackend("2")}>
        Reconnect {name}
      </button>
      {browserReloadNeeded && <p>Reload needed</p>}
    </div>
  );
}

it("alerts each browser independently when that client sees an updated backend", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <>
          <Client name="first" />
          <Client name="second" />
        </>,
      ),
    );
    const first = container.querySelector<HTMLElement>('[data-client="first"]');
    const second = container.querySelector<HTMLElement>('[data-client="second"]');
    if (!first || !second) throw new Error("Missing browser clients");
    await act(async () => first.querySelector("button")?.click());
    expect(first.textContent).toContain("Reload needed");
    expect(second.textContent).not.toContain("Reload needed");
    await act(async () => second.querySelector("button")?.click());
    expect(second.textContent).toContain("Reload needed");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("does not ask a desktop client to reload its separately bundled frontend", async () => {
  vi.mocked(hasDesktop).mockReturnValue(true);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Client name="desktop" />));
    await act(async () => container.querySelector("button")?.click());
    expect(container.textContent).not.toContain("Reload needed");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
