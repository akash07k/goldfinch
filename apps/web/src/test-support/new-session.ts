import { act } from "react";
import { hasDesktop } from "../platform/desktop-detection";

export async function openNewWorkspaceSession(target: HTMLElement) {
  const desktop = hasDesktop();
  const event = new KeyboardEvent("keydown", {
    key: "n",
    ctrlKey: desktop,
    altKey: !desktop,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => target.dispatchEvent(event));
  return event;
}
