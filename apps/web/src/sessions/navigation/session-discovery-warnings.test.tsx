// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import type { Connection } from "../../platform/foundation";
import { SessionDiscoveryWarnings } from "./session-discovery-warnings";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("keeps discovery failures visible until recovery", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (discovery?: SessionDiscovery, connection: Connection = "connected") =>
    root.render(
      <SessionDiscoveryWarnings discovery={discovery} streamError="" connection={connection} />,
    );
  try {
    await act(async () =>
      render({
        type: "session-discovery",
        directories: [],
        errors: [{ path: "C:\\broken", kind: "storage-root", message: "Cannot read storage." }],
      }),
    );
    expect(container.textContent).toContain("C:\\broken");
    expect(container.textContent).toContain("Cannot read storage.");
    await act(async () => render(undefined, "reconnecting"));
    expect(container.textContent).toContain("Reconnecting");
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(async () => render({ type: "session-discovery", directories: [], errors: [] }));
    expect(container.textContent).not.toContain("C:\\broken");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
