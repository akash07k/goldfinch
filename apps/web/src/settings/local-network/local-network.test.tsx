// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { LocalNetworkStatus } from "contracts";
import { setRemoteMode } from "../../platform/http";
import { LocalNetworkSettings } from "./local-network-settings";
import { loadLocalNetwork, saveLocalNetwork } from "./local-network-api";
import { useLocalNetwork } from "./use-local-network";
import { announceForeground } from "../../feedback/foreground-announcement";

vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const disabled: LocalNetworkStatus = {
  preference: { enabled: false, port: 4771 },
  active: false,
  urls: [],
  connected: 0,
};
const enabled: LocalNetworkStatus = {
  preference: { enabled: true, port: 4771 },
  active: true,
  urls: ["http://192.168.1.10:4771"],
  connected: 1,
};

afterEach(() => {
  setRemoteMode(false);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("restricts management to Local and validates responses", async () => {
  const fetch = vi.fn().mockImplementation(() => new Response(JSON.stringify(enabled)));
  vi.stubGlobal("fetch", fetch);
  expect(await loadLocalNetwork()).toEqual(enabled);
  expect(await saveLocalNetwork(disabled.preference)).toEqual(enabled);
  expect(fetch).toHaveBeenLastCalledWith(
    "/api/local-network",
    expect.objectContaining({ method: "POST", body: JSON.stringify(disabled.preference) }),
  );
  setRemoteMode(true);
  await expect(loadLocalNetwork()).rejects.toThrow("Select Local");
  await expect(saveLocalNetwork(disabled.preference)).rejects.toThrow("Select Local");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("rejects malformed Local network status", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...disabled, connected: -1 }))),
  );
  await expect(loadLocalNetwork()).rejects.toThrow("Invalid Local network status");
});

it("requires explicit enable and presents the active endpoint and security warning", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue(undefined);
  const render = (status: LocalNetworkStatus) => (
    <LocalNetworkSettings
      status={status}
      error=""
      saving={false}
      disabled={false}
      save={save}
      refresh={vi.fn()}
    />
  );
  try {
    await act(async () => root.render(render(disabled)));
    expect(container.textContent).toContain("unauthenticated");
    expect(container.textContent).toContain("plain HTTP");
    expect(container.textContent).toContain("Network access is disabled.");
    expect(save).not.toHaveBeenCalled();
    const pressEnter = (options: KeyboardEventInit = {}) =>
      act(async () => {
        container
          .querySelector("#local-network-port")!
          .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...options }));
      });
    await pressEnter();
    expect(save).not.toHaveBeenCalled();
    const enable = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Enable network access"),
    )!;
    await act(async () => enable.click());
    expect(save).toHaveBeenCalledWith({ enabled: true, port: 4771 });
    await act(async () => root.render(render(enabled)));
    expect(container.textContent).toContain("Network access is enabled.");
    expect(container.textContent).toContain("1 client is connected.");
    expect(container.querySelector<HTMLInputElement>("#local-network-url-0")?.value).toBe(
      "http://192.168.1.10:4771",
    );
    const port = container.querySelector<HTMLInputElement>("#local-network-port")!;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    // The port is unchanged, so Change port is unavailable.
    await pressEnter();
    await act(async () => {
      descriptor.set!.call(port, "4772");
      port.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await pressEnter({ isComposing: true });
    await pressEnter({ repeat: true });
    expect(save).toHaveBeenCalledOnce();
    await pressEnter();
    expect(save).toHaveBeenLastCalledWith({ enabled: true, port: 4772 });
    expect(document.activeElement?.textContent).toBe("Change port");
    const disable = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Disable network access"),
    )!;
    await act(async () => disable.click());
    expect(save).toHaveBeenLastCalledWith({ enabled: false, port: 4771 });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("can turn off access that is saved as enabled but not running", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const save = vi.fn().mockResolvedValue(undefined);
  try {
    await act(async () =>
      root.render(
        <LocalNetworkSettings
          status={{ ...disabled, preference: { enabled: true, port: 4771 }, error: "Port in use" }}
          error=""
          saving={false}
          disabled={false}
          save={save}
          refresh={vi.fn()}
        />,
      ),
    );
    const disable = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Disable network access",
    )!;
    await act(async () => disable.click());
    expect(save).toHaveBeenCalledExactlyOnceWith({ enabled: false, port: 4771 });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("ignores a Local status response after switching to a remote connection", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn().mockReturnValue(
      new Promise<Response>((complete) => {
        resolve = complete;
      }),
    ),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Example({ available }: { available: boolean }) {
    const network = useLocalNetwork(available);
    return <p>{network.status?.active ? "enabled" : "not enabled"}</p>;
  }
  try {
    await act(async () => root.render(<Example available />));
    setRemoteMode(true);
    await act(async () => root.render(<Example available={false} />));
    await act(async () => resolve(new Response(JSON.stringify(enabled))));
    expect(container.textContent).toBe("not enabled");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("refreshes the actual status after a failed bind instead of claiming success", async () => {
  const failure = { ...disabled, preference: { enabled: true, port: 4771 }, error: "Port in use" };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(disabled)))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: "Port in use" } }), { status: 500 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(failure))),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Example() {
    const network = useLocalNetwork(true);
    return <LocalNetworkSettings {...network} disabled={false} />;
  }
  try {
    await act(async () => root.render(<Example />));
    const enable = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Enable network access"),
    )!;
    await act(async () => enable.click());
    expect(container.textContent).toContain("Network access is disabled.");
    expect(container.textContent).toContain("Port in use");
    expect(container.textContent).not.toContain("Network access is enabled.");
    expect(announceForeground).not.toHaveBeenCalledWith(
      "Local network access enabled on port 4771.",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each(["stays", "moves"] as const)(
  "announces a confirmed network change without stealing moved focus (%s)",
  async (focus) => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(disabled)))
        .mockReturnValueOnce(new Promise<Response>((resolve) => (finish = resolve))),
    );

    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    function Example() {
      const network = useLocalNetwork(true);
      return (
        <>
          <button>Other</button>
          <LocalNetworkSettings {...network} disabled={false} />
        </>
      );
    }
    try {
      await act(async () => root.render(<Example />));
      const enable = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Enable network access",
      )!;
      enable.focus();
      await act(async () => enable.click());
      expect(document.activeElement).toBe(enable);
      expect(announceForeground).not.toHaveBeenCalled();
      const other = [...container.querySelectorAll("button")].find(
        (item) => item.textContent === "Other",
      )!;
      if (focus === "moves") other.focus();
      await act(async () => finish(new Response(JSON.stringify(enabled))));
      expect(announceForeground).toHaveBeenCalledExactlyOnceWith(
        "Local network access enabled on port 4771.",
      );
      expect(document.activeElement).toBe(
        focus === "moves" ? other : container.querySelector("#local-network-port"),
      );
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  },
);

it("focuses the section heading after a successful status retry", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response(JSON.stringify(disabled))),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Example() {
    const network = useLocalNetwork(true);
    return <LocalNetworkSettings {...network} disabled={false} />;
  }
  try {
    await act(async () => root.render(<Example />));
    const retry = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === "Retry network status",
    )!;
    retry.focus();
    await act(async () => retry.click());
    expect(document.activeElement?.textContent).toBe("Local network access");
    expect(announceForeground).toHaveBeenCalledExactlyOnceWith("Local network access disabled.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("refreshes the connected client count when the section is shown", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(enabled)))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...enabled, connected: 2 }))),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Example() {
    const network = useLocalNetwork(true);
    return network.status ? <LocalNetworkSettings {...network} disabled={false} /> : null;
  }
  try {
    await act(async () => root.render(<Example />));
    await act(async () => {});
    expect(container.textContent).toContain("2 clients are connected.");
    expect(announceForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("reports confirmed port changes and disabling, but not mismatched responses", async () => {
  const changed: LocalNetworkStatus = {
    ...enabled,
    preference: { enabled: true, port: 4772 },
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(enabled)))
      .mockResolvedValueOnce(new Response(JSON.stringify(changed)))
      .mockResolvedValueOnce(new Response(JSON.stringify(disabled)))
      .mockResolvedValueOnce(new Response(JSON.stringify(disabled))),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let network!: ReturnType<typeof useLocalNetwork>;
  function Example() {
    network = useLocalNetwork(true);
    return null;
  }
  try {
    await act(async () => root.render(<Example />));
    await act(async () => network.save({ enabled: true, port: 4772 }));
    expect(announceForeground).toHaveBeenLastCalledWith("Local network port changed to 4772.");
    await act(async () => network.save(disabled.preference));
    expect(announceForeground).toHaveBeenLastCalledWith("Local network access disabled.");
    vi.mocked(announceForeground).mockClear();
    await act(async () => network.save(enabled.preference));
    expect(announceForeground).not.toHaveBeenCalled();
    expect(network.error).toContain("not confirmed");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
