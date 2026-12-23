import { loadHistoryText } from "../../conversation/conversation";
import { announceForeground } from "../../feedback/foreground-announcement";
import { toastForeground } from "../../feedback/foreground-toast";
import { writeClipboardText } from "../../platform/clipboard";

export const historyFilters = [
  { value: "default", label: "Default" },
  { value: "no-tools", label: "No tools" },
  { value: "user-only", label: "User messages" },
  { value: "labeled-only", label: "Bookmarked" },
  { value: "all", label: "All" },
] as const;
export type HistoryFilter = (typeof historyFilters)[number]["value"];

const toggledFilters: Record<string, HistoryFilter> = {
  t: "no-tools",
  u: "user-only",
  l: "labeled-only",
  a: "all",
};

/** Pi's tree filter keys, pressed with Ctrl. Pressing a filter's key again returns to Default. */
export function filterForKey(key: string, current: HistoryFilter): HistoryFilter | undefined {
  if (key === "d") return "default";
  if (key === "o") {
    const index = historyFilters.findIndex((item) => item.value === current);
    return historyFilters[(index + 1) % historyFilters.length]!.value;
  }
  const toggled = toggledFilters[key];
  return toggled === current ? "default" : toggled;
}

/** The previous or next shown entry that other branches hang from. */
export function adjacentSplit(tree: HTMLElement, from: HTMLElement, step: -1 | 1) {
  const items = [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  for (let index = items.indexOf(from) + step; items[index]; index += step)
    if (items[index]!.dataset.split !== undefined) return items[index];
}

let latestCopy = 0;

export async function copyHistoryText(sessionId: string, targetId: string) {
  const copy = ++latestCopy;
  try {
    const text = await loadHistoryText(sessionId, targetId);
    if (copy !== latestCopy) return;
    if (!text) announceForeground("This entry has no text to copy.");
    else if (await writeClipboardText(text)) announceForeground("Entry text copied.");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    toastForeground(`Cannot copy entry text: ${detail}`, "error");
  }
}
