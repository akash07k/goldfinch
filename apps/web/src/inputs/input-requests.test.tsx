// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { ConversationState, InputRequest } from "contracts";
import { respondToInput } from "../conversation/conversation";
import { toastForeground } from "../feedback/foreground-toast";
import { InputRequests } from "./input-requests";

vi.mock("../conversation/conversation", () => ({ respondToInput: vi.fn() }));
vi.mock("../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const request: InputRequest = {
  id: "request",
  sessionId: "first",
  method: "input",
  title: "Input",
};

function session(sessionId: string, inputs: InputRequest[] = []): ConversationState["session"] {
  return {
    sessionId,
    cwd: "C:\\project",
    status: "ready",
    idle: !inputs.length,
    inputs,
    diagnostics: [],
    entries: [],
  };
}

function background(inputs: InputRequest[]): ConversationState["background"] {
  return [
    {
      sessionId: "first",
      cwd: "C:\\project",
      status: "ready",
      idle: !inputs.length,
      waiting: Boolean(inputs.length),
      inputs,
      diagnostics: [],
    },
  ];
}

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button: ${name}`);
  return found;
}

it("defers without answering and restores a partial answer on return", async () => {
  vi.mocked(respondToInput).mockResolvedValue();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    const input = document.querySelector<HTMLInputElement>("#request-text");
    if (!input) throw new Error("Missing response input");
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    if (!descriptor?.set) throw new Error("Missing input setter");
    await act(async () => {
      descriptor.set?.call(input, "partial answer");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Handle later").click());
    expect(respondToInput).not.toHaveBeenCalled();
    expect(document.querySelector("#request-text")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(button("Answer pending input")));
    await act(async () => button("Answer pending input").click());
    expect(document.querySelector<HTMLInputElement>("#request-text")?.value).toBe("partial answer");
    await act(async () => button("Handle later").click());
    await vi.waitFor(() => expect(document.activeElement).toBe(button("Answer pending input")));
    await act(async () =>
      root.render(
        <InputRequests session={session("second")} background={background([request])} connected />,
      ),
    );
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    expect(document.querySelector("#request-text")).toBeNull();
    await act(async () => button("Answer pending input").click());
    expect(document.querySelector<HTMLInputElement>("#request-text")?.value).toBe("partial answer");
    await act(async () => button("Submit").click());
    expect(respondToInput).toHaveBeenCalledWith({
      sessionId: "first",
      id: "request",
      value: "partial answer",
    });
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it.each(["opened automatically", "reopened from its button"] as const)(
  "focuses the draft after answering a request %s",
  async (opened) => {
    vi.mocked(respondToInput).mockResolvedValue();
    const composer = document.body.appendChild(document.createElement("textarea"));
    composer.id = "conversation-draft";
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<InputRequests session={session("first", [request])} connected />),
      );
      if (opened === "reopened from its button") {
        await act(async () => button("Handle later").click());
        await act(async () => button("Answer pending input").click());
      }
      await act(async () => button("Submit").click());
      await act(async () => root.render(<InputRequests session={session("first")} connected />));
      await vi.waitFor(() => expect(document.activeElement).toBe(composer));
    } finally {
      await act(async () => root.unmount());
      container.remove();
      composer.remove();
      vi.resetAllMocks();
    }
  },
);

it("shows a sign-in link from a pending snapshot after reopening the frontend", async () => {
  const pending: InputRequest = {
    ...request,
    title: 'Waiting for sign-in to "fixture".',
    mcpAuthorizationUrl: "https://example.test/authorize?code=fixture",
  };
  const container = document.body.appendChild(document.createElement("div"));
  const first = createRoot(container);
  try {
    await act(async () =>
      first.render(<InputRequests session={session("first", [pending])} connected />),
    );
    expect(document.querySelector<HTMLAnchorElement>('[role="dialog"] a')?.href).toBe(
      pending.mcpAuthorizationUrl,
    );
    await act(async () => first.unmount());
    const reopened = createRoot(container);
    try {
      await act(async () =>
        reopened.render(<InputRequests session={session("first", [pending])} connected />),
      );
      expect(document.querySelector<HTMLAnchorElement>('[role="dialog"] a')?.href).toBe(
        pending.mcpAuthorizationUrl,
      );
    } finally {
      await act(async () => reopened.unmount());
    }
  } finally {
    container.remove();
    vi.resetAllMocks();
  }
});

it("reports an active request failure once and keeps the response", async () => {
  vi.mocked(respondToInput).mockRejectedValue(new Error("Cannot submit"));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    const input = document.querySelector<HTMLInputElement>("#request-text");
    if (!input) throw new Error("Missing response input");
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "draft", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => button("Submit").click());
    expect(input.value).toBe("draft");
    expect(document.body.textContent).toContain("Cannot submit");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith("Cannot submit", "error");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("treats Escape as Handle later and confirms Cancel on an unfinished extension input", async () => {
  vi.mocked(respondToInput).mockResolvedValue();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  async function escape() {
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      ),
    );
  }
  function responseInput() {
    const input = document.querySelector<HTMLInputElement>("#request-text");
    if (!input) throw new Error("Missing response input");
    return input;
  }
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    await act(async () => {
      responseInput().focus();
      Reflect.set(HTMLInputElement.prototype, "value", "unfinished", responseInput());
      responseInput().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await escape();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => button("Answer pending input").click());
    const input = responseInput();
    expect(input.value).toBe("unfinished");
    await act(async () => input.focus());
    await act(async () => button("Cancel").click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Cancel input request?",
    );
    await escape();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("unfinished");
    await act(async () => button("Cancel").click());
    await act(async () => button("Keep editing").click());
    expect(document.activeElement).toBe(input);
    expect(respondToInput).not.toHaveBeenCalled();
    await act(async () => button("Cancel").click());
    await act(async () => button("Cancel request").click());
    expect(respondToInput).toHaveBeenCalledOnce();
    expect(respondToInput).toHaveBeenCalledWith({
      sessionId: "first",
      id: "request",
      value: null,
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("reports and discards a deferred request that expires in the background", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    await act(async () => button("Handle later").click());
    await act(async () =>
      root.render(
        <InputRequests session={session("second")} background={background([request])} connected />,
      ),
    );
    await act(async () =>
      root.render(
        <InputRequests session={session("second")} background={background([])} connected />,
      ),
    );
    expect(toastForeground).toHaveBeenCalledWith(
      "An input request is no longer pending; it was answered, expired, or canceled.",
      "info",
    );
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    expect(document.querySelector("#request-text")).toBeNull();
    expect(respondToInput).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("moves focus to the message box when a focused Answer pending input expires", async () => {
  const draft = document.body.appendChild(document.createElement("textarea"));
  draft.id = "conversation-draft";
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    await act(async () => button("Handle later").click());
    button("Answer pending input").focus();
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    expect(document.activeElement).toBe(draft);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    draft.remove();
    vi.resetAllMocks();
  }
});

it("delivers an unfocused expiration notice once when focus returns", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    expect(toastForeground).toHaveBeenCalledOnce();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledTimes(2);
    expect(toastForeground).toHaveBeenLastCalledWith(
      "An input request is no longer pending; it was answered, expired, or canceled.",
      "info",
    );
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(toastForeground).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("defers the notice when an expired submission could not be announced", async () => {
  let foreground = false;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  const expired = { ...request, expiresAt: Date.now() - 1 };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [expired])} connected />),
    );
    await act(async () => button("Submit").click());
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    foreground = true;
    vi.mocked(toastForeground).mockClear();
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledExactlyOnceWith(
      "An input request is no longer pending; it was answered, expired, or canceled.",
      "info",
    );
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("reports a removed in-flight request and its failure only after the answer fails", async () => {
  let foreground = false;
  let reject!: (error: Error) => void;
  vi.mocked(toastForeground).mockImplementation(() => foreground);
  vi.mocked(respondToInput).mockReturnValue(
    new Promise<void>((_, fail) => {
      reject = fail;
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    await act(async () => button("Submit").click());
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    vi.mocked(toastForeground).mockClear();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).not.toHaveBeenCalled();
    foreground = false;
    await act(async () => reject(new Error("Cannot submit")));
    vi.mocked(toastForeground).mockClear();
    foreground = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).toHaveBeenCalledWith(
      "An input request is no longer pending; it was answered, expired, or canceled.",
      "info",
    );
    expect(toastForeground).toHaveBeenCalledWith("Cannot submit", "error");
    await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    expect(toastForeground).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it.each(["removed first", "answered first"] as const)(
  "does not announce a successful input answer when %s",
  async (order) => {
    let resolve!: () => void;
    vi.mocked(respondToInput).mockReturnValue(
      new Promise<void>((complete) => {
        resolve = complete;
      }),
    );
    vi.mocked(toastForeground).mockReturnValue(true);
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(<InputRequests session={session("first", [request])} connected />),
      );
      await act(async () => button("Submit").click());
      if (order === "removed first") {
        await act(async () => root.render(<InputRequests session={session("first")} connected />));
        expect(toastForeground).not.toHaveBeenCalled();
        await act(async () => resolve());
      } else {
        await act(async () => resolve());
        await act(async () => root.render(<InputRequests session={session("first")} connected />));
      }
      expect(toastForeground).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.resetAllMocks();
    }
  },
);

it("does not deliver a deferred disappearance notice after the answer succeeds", async () => {
  let resolve!: () => void;
  vi.mocked(toastForeground).mockReturnValue(false);
  vi.mocked(respondToInput).mockReturnValue(
    new Promise<void>((complete) => {
      resolve = complete;
    }),
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(<InputRequests session={session("first", [request])} connected />),
    );
    await act(async () => button("Submit").click());
    await act(async () => root.render(<InputRequests session={session("first")} connected />));
    await act(async () => resolve());
    vi.mocked(toastForeground).mockClear();
    vi.mocked(toastForeground).mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(toastForeground).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.resetAllMocks();
  }
});

it("keeps background trust requests from stealing focus and focuses them when selected", async () => {
  const trust: InputRequest = {
    id: "trust",
    sessionId: "first",
    method: "project-trust",
    title: "Trust this project?",
  };
  const container = document.createElement("div");
  const current = document.createElement("button");
  document.body.append(container, current);
  const root = createRoot(container);
  try {
    current.focus();
    await act(async () =>
      root.render(
        <InputRequests session={session("second")} background={background([trust])} connected />,
      ),
    );
    expect(document.activeElement).toBe(current);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () =>
      root.render(<InputRequests session={session("first", [trust])} connected />),
    );
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Trust this project?");
    await vi.waitFor(() => expect(dialog?.contains(document.activeElement)).toBe(true));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    current.remove();
    vi.resetAllMocks();
  }
});
