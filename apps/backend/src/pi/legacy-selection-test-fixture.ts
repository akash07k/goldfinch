import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validateConversationSelection, type ConversationSelection } from "contracts";

export async function saveSelection(dataRoot: string, selection: ConversationSelection) {
  await writeFile(join(dataRoot, "conversation.json"), JSON.stringify(selection));
}

export async function loadSelection(dataRoot: string) {
  const contents = await readFile(join(dataRoot, "conversation.json"), "utf8");
  return validateConversationSelection(JSON.parse(contents) as unknown);
}
