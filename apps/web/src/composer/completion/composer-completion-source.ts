import { fuzzyFilter } from "@earendil-works/pi-tui/dist/fuzzy.js";
import {
  loadCommandArguments,
  loadSessionCommands,
  loadSessionPaths,
} from "../../conversation/conversation";
import { matchesCommand, type CompletionContext } from "./composer-completion";

export type CompletionItem = {
  value: string;
  label: string;
  accessibleLabel?: string;
  description?: string;
  directory?: boolean;
};

export function rankCommands(commands: CompletionItem[], prefix: string) {
  const eligible = commands.filter((item) => matchesCommand(item.value, prefix));
  const bare = fuzzyFilter(eligible, prefix, (item) =>
    item.value.startsWith("skill:") ? item.value.slice("skill:".length) : item.value,
  );
  const bareSet = new Set(bare);
  const full = fuzzyFilter(
    eligible.filter((item) => item.value.startsWith("skill:") && !bareSet.has(item)),
    prefix,
    (item) => item.value,
  );
  const ranked = [...bare, ...full];
  const rankedSet = new Set(ranked);
  return [...ranked, ...eligible.filter((item) => !rankedSet.has(item))];
}

export async function loadCompletion(
  sessionId: string,
  context: CompletionContext,
): Promise<{ items: CompletionItem[]; catalog?: CompletionItem[]; warnings?: string[] }> {
  if (context.kind === "path") {
    const { items, warnings } = await loadSessionPaths({ sessionId, prefix: context.prefix });
    return {
      items: items.map(({ path, directory }) => ({
        value: path,
        label: path,
        directory,
      })),
      warnings,
    };
  }
  const { commands } = await loadSessionCommands(sessionId);
  if (context.kind === "command") {
    const catalog = commands.map(({ name, description, source }) => ({
      value: name,
      label: `/${name}`,
      ...(source === "skill"
        ? {
            accessibleLabel: `${name.slice("skill:".length)}, skill${description ? ` — ${description}` : ""}`,
          }
        : {}),
      ...(description === undefined ? {} : { description }),
    }));
    return { items: rankCommands(catalog, context.prefix), catalog };
  }
  if (!commands.some((item) => item.source === "extension" && item.name === context.command))
    return { items: [] };
  return {
    items: await loadCommandArguments({
      sessionId,
      command: context.command,
      prefix: context.prefix,
    }),
  };
}
