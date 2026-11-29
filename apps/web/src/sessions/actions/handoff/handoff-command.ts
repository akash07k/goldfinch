import type { HandoffDestination } from "contracts";

export const handoffThinkingLevels: HandoffDestination["continuation"]["thinkingLevel"][] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export function parseHandoffCommand(argument: string | undefined) {
  let rest = argument?.trim() ?? "";
  let writer: "fresh" | "live" | undefined;
  let same = false;
  while (rest.startsWith("--")) {
    const match = /^(--\S+)(?:\s+|$)/.exec(rest);
    if (!match) break;
    const flag = match[1];
    rest = rest.slice(match[0].length);
    if (flag === "--same") same = true;
    else if (flag === "--fresh" || flag === "--live") {
      const selected = flag === "--fresh" ? "fresh" : "live";
      if (writer && writer !== selected)
        throw new Error("Choose either --fresh or --live, not both.");
      writer = selected;
    } else throw new Error(`Unknown handoff option ${flag}.`);
  }
  return { writer, same, instructions: rest.trim() };
}
