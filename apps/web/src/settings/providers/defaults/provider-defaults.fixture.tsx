import { act } from "react";
import { createRoot } from "react-dom/client";
import type { ProviderDefaultsRequest, ProviderDefaultsState } from "contracts";
import { afterEach, vi } from "vite-plus/test";
import { setRemoteMode } from "../../../platform/http";
import { ProviderDefaultsDialog } from "./provider-defaults-dialog";

const mocks = vi.hoisted(() => ({
  announce: vi.fn(),
  toast: vi.fn(),
  choose: vi.fn().mockResolvedValue("C:\\chosen"),
}));
vi.mock("../../../feedback/foreground-announcement", () => ({
  announceForeground: mocks.announce,
}));
vi.mock("../../../feedback/foreground-toast", () => ({ toastForeground: mocks.toast }));
vi.mock("../../../platform/platform", () => ({ chooseWorkingDirectory: mocks.choose }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
export const announceForeground = mocks.announce;
export const chooseWorkingDirectory = mocks.choose;
export const toastForeground = mocks.toast;

type Target = ProviderDefaultsRequest["target"];
const empty = {
  provider: { value: null, source: "none", invalid: false },
  model: { value: null, source: "none", invalid: false },
} satisfies ProviderDefaultsState["global"];

export function state(target: Target): ProviderDefaultsState {
  return {
    target,
    globalPath: "settings.json",
    projectPath: target.project ? ".pi\\settings.json" : null,
    projectCwd: target.project ? "C:\\project" : null,
    projectTrust: target.project ? true : null,
    automaticTrustPolicy: null,
    modelContext: "setup",
    revisions: { global: "one", project: target.project ? "two" : null },
    global: empty,
    project: target.project ? empty : null,
    effective: empty,
    effectiveIfTrusted: empty,
    enabledModels: { value: null, source: "none", invalid: false },
    scopeIfTrusted: { value: null, source: "none", invalid: false },
    effectiveScope: "unrestricted",
    models: [{ provider: "local", id: "model", name: "Local model", available: true }],
  };
}

export function button(name: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!found) throw new Error(`Missing button ${name}`);
  return found;
}

export async function click(name: string) {
  await act(async () => button(name).click());
}

export async function input(id: string, value: string) {
  const field = document.querySelector<HTMLInputElement>(`#${id}`);
  if (!field) throw new Error(`Missing input ${id}`);
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", value, field);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export async function select(value: string) {
  const field = document.querySelector<HTMLSelectElement>("#defaults-scope");
  if (!field) throw new Error("Missing scope selector");
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export async function selectCatalog(id: string, value: string) {
  const field = document.querySelector<HTMLSelectElement>(`#${id}`);
  if (!field) throw new Error(`Missing catalog selector ${id}`);
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export function fixture() {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const requests: ProviderDefaultsRequest[] = [];
  let save = async (): Promise<Response> => Response.json({ status: "saved" });
  let load: (target: Target) => ProviderDefaultsState | Promise<ProviderDefaultsState> = state;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options: RequestInit) => {
      if (typeof options.body !== "string") throw new Error("Missing JSON request");
      const request = JSON.parse(options.body) as ProviderDefaultsRequest;
      requests.push(request);
      return request.action === "load" ? Response.json(await load(request.target)) : save();
    }),
  );
  return {
    requests,
    onLoad: (handler: typeof load) => {
      load = handler;
    },
    onSave: (handler: typeof save) => {
      save = handler;
    },
    render: async (sessionId?: string, desktopAvailable = true, available = true) => {
      await act(async () =>
        root.render(
          <ProviderDefaultsDialog
            available={available}
            desktopAvailable={desktopAvailable}
            sessionId={sessionId}
          />,
        ),
      );
    },
    dispose: async () => {
      await act(async () => root.unmount());
      element.remove();
    },
  };
}

afterEach(() => {
  setRemoteMode(false);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
