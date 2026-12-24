// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ConversationState, InputRequest } from "contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { unavailable } from "../../test-support/unavailable";
import { respondToInput } from "../../conversation/conversation";
import { InputRequests } from "../../inputs/input-requests";
import { DeferredInputProvider } from "../../inputs/deferred-input";
import { loadMcpConfig, runMcpAction } from "./mcp-api";
import { McpManagerDialog } from "./mcp-manager-dialog";

vi.mock("./mcp-api", () => ({
  loadMcpConfig: vi.fn(),
  saveMcpConfig: vi.fn(),
  runMcpAction: vi.fn(),
}));
vi.mock("../../conversation/conversation", () => ({ respondToInput: vi.fn() }));
vi.mock("../../feedback/foreground-announcement", () => ({ announceForeground: vi.fn() }));
vi.mock("../../feedback/foreground-toast", () => ({ toastForeground: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(() => vi.resetAllMocks());

function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

it("allows a sign-in input while the manager action is pending", async () => {
  vi.mocked(loadMcpConfig).mockImplementation(async (target) => ({
    target,
    personalPath: "personal",
    projectPath: "project",
    projectTrusted: true,
    revisions: { personal: "one", project: "two" },
    personal: {},
    project: {},
  }));
  let finish!: () => void;
  vi.mocked(runMcpAction).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            sessionId: "session",
            notices: [{ level: "info", message: "Done" }],
            tools: [],
          });
      }),
  );
  vi.mocked(respondToInput).mockResolvedValue();
  const request: InputRequest = {
    id: "signin",
    sessionId: "session",
    method: "input",
    title: 'Waiting for sign-in to "fixture".',
    mcpAuthorizationUrl: "https://example.test/authorize?code=fixture",
  };
  const session: ConversationState["session"] = {
    sessionId: "session",
    cwd: "project",
    status: "ready",
    idle: true,
    inputs: [],
    diagnostics: [],
    entries: [],
  };
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const render = async (input: boolean) =>
    act(async () =>
      root.render(
        <DeferredInputProvider>
          <McpManagerDialog sessionId="session" available desktopAvailable />
          <InputRequests session={{ ...session, inputs: input ? [request] : [] }} connected />
        </DeferredInputProvider>,
      ),
    );
  try {
    await render(false);
    await act(async () => button("Manage MCP servers").click());
    await act(async () => button("Sign in").click());
    await render(true);
    const signInLink = [...document.querySelectorAll<HTMLAnchorElement>("a")].find(
      (link) =>
        link.textContent === "Open MCP sign-in page" && !link.closest('[aria-hidden="true"]'),
    );
    expect(signInLink?.href).toBe("https://example.test/authorize?code=fixture");
    const input = document.querySelector<HTMLInputElement>("#request-text")!;
    await act(async () => {
      Reflect.set(HTMLInputElement.prototype, "value", "unfinished", input);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(unavailable(button("Close MCP manager"))).toBe(true);
    await act(async () => button("Handle later").click());
    const managerLink = [...document.querySelectorAll<HTMLAnchorElement>("a")].find(
      (link) =>
        link.textContent === "Open MCP sign-in page" && !link.closest('[aria-hidden="true"]'),
    );
    expect(managerLink?.href).toBe("https://example.test/authorize?code=fixture");
    const pending = [...document.querySelectorAll("button")].find(
      (item) =>
        item.textContent === "Answer pending input" &&
        !item.closest('[aria-hidden="true"], [inert]'),
    )!;
    expect(pending.closest('[role="dialog"]')).not.toBeNull();
    pending.focus();
    expect(document.activeElement).toBe(pending);
    await act(async () => pending.click());
    expect(document.querySelector<HTMLInputElement>("#request-text")?.value).toBe("unfinished");
    expect(document.querySelector<HTMLAnchorElement>('[role="dialog"] a')?.href).toContain(
      "https://example.test/authorize",
    );
    await act(async () => button("Submit").click());
    expect(respondToInput).toHaveBeenCalledWith({
      sessionId: "session",
      id: "signin",
      value: "unfinished",
    });
    await render(false);
    await act(async () => finish());
    expect(document.body.textContent).toContain("Done");
    expect(unavailable(button("Close MCP manager"))).toBe(false);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
});
