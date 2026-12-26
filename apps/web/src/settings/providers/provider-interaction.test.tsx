// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { notificationDelivery } from "../../notifications/notification-client";
import { ProviderNotices, ProviderPrompt } from "./provider-interaction";

vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it("offers the standard GitHub sign-in before revealing the enterprise URL field", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const submit = vi.fn().mockResolvedValue(false);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const prompt = {
    type: "text" as const,
    id: "enterprise",
    message: "GitHub Enterprise URL/domain (blank for github.com)",
    placeholder: "company.ghe.com",
  };
  try {
    await act(async () =>
      root.render(
        <ProviderPrompt
          prompt={prompt}
          githubEnterprise
          busy={false}
          describedBy="sign-in-instructions"
          submit={submit}
        />,
      ),
    );
    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>("button")];
    const standard = buttons().find((button) => button.textContent === "Continue with github.com");
    const custom = buttons().find(
      (button) => button.textContent === "Enter a custom GitHub Enterprise URL",
    );
    if (!standard || !custom) throw new Error("Missing GitHub sign-in choices");
    expect(standard.getAttribute("aria-describedby")).toBe("sign-in-instructions");
    expect(custom.getAttribute("aria-describedby")).toBe("sign-in-instructions");
    expect(container.querySelector("#provider-answer")).toBeNull();
    expect(submit).not.toHaveBeenCalled();
    standard.focus();
    await act(async () =>
      root.render(<ProviderPrompt prompt={prompt} githubEnterprise busy submit={submit} />),
    );
    expect(document.activeElement).toBe(standard);
    await act(async () => standard.click());
    expect(submit).not.toHaveBeenCalled();
    await act(async () =>
      root.render(<ProviderPrompt prompt={prompt} githubEnterprise busy={false} submit={submit} />),
    );
    await act(async () => standard.click());
    expect(submit).toHaveBeenCalledWith("");
    submit.mockClear();
    custom.focus();
    await act(async () => custom.click());
    const input = container.querySelector<HTMLInputElement>("#provider-answer");
    if (!input) throw new Error("Missing custom GitHub URL input");
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(input);
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!descriptor?.set) throw new Error("Missing URL input setter");
    await act(async () => {
      descriptor.set?.call(input, "company.ghe.com");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(submit).toHaveBeenCalledWith("company.ghe.com");
    custom.focus();
    await act(async () => custom.click());
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(custom);
  } finally {
    await act(async () => root.unmount());
    focused.mockRestore();
    container.remove();
  }
});

it("focuses a new prompt after the dialog restores focus to its container", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const frames: FrameRequestCallback[] = [];
  const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  try {
    await act(async () =>
      root.render(
        <div role="dialog" tabIndex={-1}>
          <button>Start</button>
        </div>,
      ),
    );
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    const start = container.querySelector<HTMLButtonElement>("button");
    if (!dialog || !start) throw new Error("Missing dialog controls");
    start.focus();
    window.requestAnimationFrame(() => dialog.focus());
    await act(async () =>
      root.render(
        <div role="dialog" tabIndex={-1}>
          <ProviderPrompt
            prompt={{ type: "secret", id: "prompt", message: "API key" }}
            busy={false}
            submit={async () => false}
          />
        </div>,
      ),
    );
    for (const frame of frames) frame(0);
    expect(document.activeElement).toBe(container.querySelector("#provider-answer"));
  } finally {
    await act(async () => root.unmount());
    request.mockRestore();
    focused.mockRestore();
    container.remove();
  }
});

it("does not move prompt focus back after the user moves elsewhere", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const frames: FrameRequestCallback[] = [];
  const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  try {
    await act(async () =>
      root.render(
        <div role="dialog">
          <ProviderPrompt
            prompt={{ type: "secret", id: "prompt", message: "API key" }}
            busy={false}
            submit={async () => false}
          />
          <button>Close</button>
        </div>,
      ),
    );
    const close = container.querySelector<HTMLButtonElement>("button");
    if (!close) throw new Error("Missing close action");
    close.focus();
    for (const frame of frames) frame(0);
    expect(document.activeElement).toBe(close);
  } finally {
    await act(async () => root.unmount());
    request.mockRestore();
    focused.mockRestore();
    container.remove();
  }
});

it("focuses a required key and lets the user show it without accepting blank input", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const submit = vi.fn().mockResolvedValue(false);
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    await act(async () =>
      root.render(
        <ProviderPrompt
          prompt={{ type: "secret", id: "prompt", message: "API key", required: true }}
          busy={false}
          describedBy="sign-in-instructions"
          submit={submit}
        />,
      ),
    );
    const input = container.querySelector<HTMLInputElement>("#provider-answer");
    const show = container.querySelector<HTMLInputElement>("#provider-show-key");
    if (!input || !show) throw new Error("Missing key controls");
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(document.activeElement).toBe(input);
    expect(input.type).toBe("password");
    await act(async () => show.click());
    expect(input.type).toBe("text");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!descriptor?.set) throw new Error("Missing value setter");
    await act(async () => {
      descriptor.set?.call(input, "  ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(submit).not.toHaveBeenCalled();
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(
      "sign-in-instructions provider-answer-error",
    );
    expect(container.textContent).toContain("This field is required");
    expect(document.activeElement).toBe(input);
    expect(announceForeground).toHaveBeenCalledWith("This field is required.");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    focused.mockRestore();
  }
});

it("retains a failed secret response and clears it after acceptance", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const submit = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  try {
    await act(async () =>
      root.render(
        <ProviderPrompt
          prompt={{ type: "secret", id: "prompt", message: "API key" }}
          busy={false}
          submit={submit}
        />,
      ),
    );
    const input = container.querySelector<HTMLInputElement>("input");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!input || !descriptor?.set) throw new Error("Missing secret input");
    expect(input.type).toBe("password");
    expect(container.querySelector("label")?.htmlFor).toBe(input.id);
    await act(async () => {
      descriptor.set?.call(input, "fixture-secret");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    input.focus();
    await act(async () =>
      root.render(
        <ProviderPrompt
          prompt={{ type: "secret", id: "prompt", message: "API key" }}
          busy
          submit={submit}
        />,
      ),
    );
    expect(document.activeElement).toBe(input);
    expect(input.readOnly).toBe(true);
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(submit).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        <ProviderPrompt
          prompt={{ type: "secret", id: "prompt", message: "API key" }}
          busy={false}
          submit={submit}
        />,
      ),
    );
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(submit).toHaveBeenCalledWith("fixture-secret");
    expect(input.value).toBe("fixture-secret");
    expect(container.textContent).not.toContain("fixture-secret");
    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(submit).toHaveBeenCalledTimes(2);
    expect(input.value).toBe("");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("presents selectable options and provider browser links", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const submit = vi.fn().mockResolvedValue(false);
  const openUrl = vi.fn();
  try {
    await act(async () =>
      root.render(
        <>
          <ProviderPrompt
            prompt={{
              type: "select",
              id: "choice",
              message: "Sign-in method",
              options: [{ id: "one", label: "Browser", description: "Use a browser" }],
            }}
            busy={false}
            describedBy="sign-in-instructions"
            submit={submit}
          />
          <ProviderNotices
            notices={[
              { type: "auth_url", url: "https://example.test/auth", instructions: "Sign in" },
              {
                type: "device_code",
                verificationUri: "https://example.test/device",
                userCode: "ABCD",
              },
            ]}
            openUrl={openUrl}
          />
        </>,
      ),
    );
    const select = container.querySelector("select");
    if (!select) throw new Error("Missing selection");
    expect(select.getAttribute("aria-describedby")).toBe("sign-in-instructions");
    expect(container.textContent).toContain("Browser — Use a browser");
    expect(container.textContent).toContain("ABCD");
    await act(async () => {
      select.value = "one";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });

    await act(async () =>
      container
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    expect(submit).toHaveBeenCalledWith("one");
    const open = [...container.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("Open provider page"),
    );
    if (!open) throw new Error("Missing provider link");
    await act(async () => open.click());
    expect(openUrl).toHaveBeenCalledWith("https://example.test/device");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("copies a device code only on request and reports clipboard failures", async () => {
  const record = vi.spyOn(notificationDelivery, "record").mockImplementation(() => {});
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const notice = {
    type: "device_code" as const,
    verificationUri: "https://example.test/device",
    userCode: "ABCD",
  };
  try {
    await act(async () => root.render(<ProviderNotices notices={[notice]} openUrl={() => {}} />));
    const copy = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Copy device code",
    );
    if (!copy) throw new Error("Missing copy action");
    expect(writeText).not.toHaveBeenCalled();
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith("ABCD");
    expect(toastForeground).toHaveBeenCalledWith("Device code copied.", "success");
    expect(record).not.toHaveBeenCalled();
    writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
    await act(async () => copy.click());
    expect(container.textContent).toContain("Cannot copy the device code. Copy it manually.");
    expect(toastForeground).toHaveBeenCalledWith(
      "Cannot copy the device code. Copy it manually.",
      "error",
    );
    expect(record).toHaveBeenCalledWith({
      source: "frontend",
      kind: "error",
      message: "Cannot copy the device code. Copy it manually.",
    });
    expect(announceForeground).not.toHaveBeenCalledWith(
      "Cannot copy the device code. Copy it manually.",
    );
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(async () =>
      root.render(
        <ProviderNotices notices={[{ ...notice, copyCodeOnConfirm: false }]} openUrl={() => {}} />,
      ),
    );
    expect(container.textContent).not.toContain("Copy device code");
    expect(writeText).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    record.mockRestore();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("displays and copies the device sign-in URL for use on another device", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const verificationUri = "https://example.test/device?user_code=ABCD";
  try {
    await act(async () =>
      root.render(
        <ProviderNotices
          notices={[{ type: "device_code", verificationUri, userCode: "ABCD" }]}
          openUrl={() => {}}
        />,
      ),
    );
    expect(container.textContent).toContain(`Sign-in URL: ${verificationUri}`);
    const copy = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Copy sign-in URL",
    );
    if (!copy) throw new Error("Missing copy action");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith(verificationUri);
    expect(toastForeground).toHaveBeenCalledWith("Sign-in URL copied.", "success");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("displays and copies the sign-in URL without announcing the URL", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const url = "https://example.test/authorize?code=sensitive";
  try {
    await act(async () =>
      root.render(<ProviderNotices notices={[{ type: "auth_url", url }]} openUrl={() => {}} />),
    );
    expect(container.textContent).toContain(url);
    const copy = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Copy sign-in URL",
    );
    if (!copy) throw new Error("Missing copy action");
    await act(async () => copy.click());
    expect(writeText).toHaveBeenCalledWith(url);
    expect(toastForeground).toHaveBeenCalledWith("Sign-in URL copied.", "success");
    expect(JSON.stringify(vi.mocked(toastForeground).mock.calls)).not.toContain(url);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});
