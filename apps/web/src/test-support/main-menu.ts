import { act } from "react";

export async function openMainMenuAction(
  container: HTMLElement,
  menu: string,
  ...actions: string[]
) {
  const trigger = [
    ...container.querySelectorAll<HTMLButtonElement>('[role="menubar"] button'),
  ].find((item) => item.textContent === menu);
  if (!trigger) throw new Error(`Missing ${menu} menu`);
  await act(async () => trigger.click());
  for (const action of actions) {
    const item = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find(
      (candidate) => candidate.textContent?.startsWith(action),
    );
    if (!item) throw new Error(`Missing menu action: ${action}`);
    await act(async () => item.click());
  }
  return trigger;
}
