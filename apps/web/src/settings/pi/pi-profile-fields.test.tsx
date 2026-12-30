// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { PiProfile } from "contracts";
import { PiProfileFields } from "./pi-profile-fields";
import { loadPiProfile } from "../settings-api";

vi.mock("../settings-api", () => ({ loadPiProfile: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("shows the backend override and edits an existing directory choice", async () => {
  vi.mocked(loadPiProfile).mockResolvedValue({
    choice: { kind: "shared" },
    activeDirectory: "C:\\profile",
    environmentOverride: true,
    pendingRestart: false,
  });
  let latest: PiProfile = { kind: "shared" };
  function Example() {
    const [value, setValue] = useState<PiProfile>(latest);
    return (
      <PiProfileFields
        value={value}
        saved={undefined}
        available
        active
        onChange={(next) => {
          latest = next;
          setValue(next);
        }}
      />
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Example />));
    expect(container.textContent).toContain("PI_CODING_AGENT_DIR overrides the saved choice.");
    const select = container.querySelector<HTMLSelectElement>("#pi-profile")!;
    await act(async () => {
      select.value = "directory";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const input = container.querySelector<HTMLInputElement>("#pi-profile-directory")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "C:\\other",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(latest).toEqual({ kind: "directory", path: "C:\\other" });
    expect(container.textContent).toContain("not a security or isolation boundary");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
