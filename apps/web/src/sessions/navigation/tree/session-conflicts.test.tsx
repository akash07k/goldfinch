// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { SessionDiscovery } from "contracts";
import { toastForeground } from "../../../feedback/foreground-toast";
import { SessionDiscoveryWarnings } from "../session-discovery-warnings";
import { SessionTree } from "./session-tree";

vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("reports a retained session conflict once near the session tree", async () => {
  const path = "C:\\sessions\\one.jsonl";
  const discovery: SessionDiscovery = {
    type: "session-discovery",
    directories: [],
    errors: [
      {
        kind: "external-change",
        path,
        message:
          "The retained session file changed or is unavailable. Restart before reopening it; restore it first if missing.",
      },
    ],
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <>
          <SessionTree discovery={discovery} canOpen canManage onOpen={vi.fn()} />
          <SessionDiscoveryWarnings discovery={discovery} streamError="" connection="connected" />
        </>,
      ),
    );
    expect(container.querySelector("[role=alert]")).toBeNull();
    expect(container.textContent).toContain(path);
    expect(container.textContent).toContain("Restart before reopening");
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "Session discovery reported problems. Details are listed on the page.",
      "error",
    );
    await act(async () =>
      root.render(
        <>
          <SessionTree discovery={{ ...discovery }} canOpen canManage onOpen={vi.fn()} />
          <SessionDiscoveryWarnings
            discovery={{ ...discovery }}
            streamError=""
            connection="connected"
          />
        </>,
      ),
    );
    expect(toastForeground).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});

it("does not claim there are no sessions when storage cannot be read", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (errors: Extract<SessionDiscovery, { type: "session-discovery" }>["errors"]) =>
    act(async () =>
      root.render(
        <SessionTree
          discovery={{ type: "session-discovery", directories: [], errors }}
          canOpen
          canManage
          onOpen={vi.fn()}
        />,
      ),
    );
  try {
    await render([{ kind: "storage-root", path: "C:\\sessions", message: "Cannot read." }]);
    expect(container.textContent).not.toContain("No saved sessions found.");
    await render([]);
    expect(container.textContent).toContain("No saved sessions found.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports new discovery problems and invalid data again after recovery", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const warning: SessionDiscovery = { type: "session-discovery-error", message: "Unavailable." };
  const render = (discovery: SessionDiscovery | undefined, streamError = "") =>
    act(async () =>
      root.render(
        <SessionDiscoveryWarnings
          discovery={discovery}
          streamError={streamError}
          connection="connected"
        />,
      ),
    );
  try {
    await render(warning);
    expect(container.textContent).toContain("Unavailable.");
    expect(container.querySelector("[role=alert]")).toBeNull();
    await render({ ...warning });
    expect(toastForeground).toHaveBeenCalledTimes(1);
    await render({ type: "session-discovery-error", message: "Another failure." });
    expect(toastForeground).toHaveBeenLastCalledWith("Another failure.", "error");
    await render(undefined, "Invalid discovery.");
    expect(toastForeground).toHaveBeenLastCalledWith("Invalid discovery.", "error");
    await render(undefined);
    await render(undefined, "Invalid discovery.");
    expect(toastForeground).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.clearAllMocks();
  }
});
