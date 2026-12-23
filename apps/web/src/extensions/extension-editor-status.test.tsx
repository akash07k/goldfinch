// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";
import { ExtensionEditorStatus } from "./extension-editor-status";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Control = Parameters<typeof ExtensionEditorStatus>[0]["control"];
const idle = { notice: "", issue: "", claimNeeded: false, uncertain: false, canClaim: true };

it.each([
  { label: "Claim editor update", shown: { claimNeeded: true } },
  { label: "I reviewed this update", shown: { issue: "Unconfirmed", uncertain: true } },
  { label: "Retry editor update", shown: { issue: "Failed" } },
])("moves focus to the message box when the focused $label goes away", async ({ label, shown }) => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (state: object) =>
    act(async () =>
      root.render(
        <>
          <textarea id="conversation-draft" />
          <ExtensionEditorStatus control={{ ...idle, ...state } as unknown as Control} />
        </>,
      ),
    );
  try {
    await render(shown);
    const button = [...container.querySelectorAll("button")].find(
      (item) => item.textContent === label,
    )!;
    button.focus();
    await render({});
    expect(document.activeElement).toBe(container.querySelector("textarea"));
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
