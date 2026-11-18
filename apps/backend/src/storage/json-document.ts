import { applyEdits, findNodeAtLocation, modify, parseTree, visit } from "jsonc-parser";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type JsonEdit = { path: (string | number)[]; value: Json | undefined };

export class JsonEntryMissingError extends Error {}

export function hasDuplicateJsonKeys(text: string): boolean {
  const keys: Set<string>[] = [];
  let duplicate = false;
  visit(text.replace(/^\uFEFF/u, ""), {
    onObjectBegin: () => {
      keys.push(new Set());
    },
    onObjectProperty: (name) => {
      const current = keys[keys.length - 1];
      if (!current) throw new Error("Cannot inspect JSON object.");
      if (current.has(name)) duplicate = true;
      current.add(name);
    },
    onObjectEnd: () => {
      keys.pop();
    },
  });
  return duplicate;
}

export function editJsonDocument(text: string, changes: JsonEdit[]): string {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  let contents = text.slice(bom.length);
  for (const change of changes) {
    if (change.value === undefined) {
      const root = parseTree(contents);
      if (!root || !findNodeAtLocation(root, change.path)) throw new JsonEntryMissingError();
    }
    contents = applyEdits(
      contents,
      modify(contents, change.path, change.value, {
        formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
      }),
    );
  }
  return bom + contents;
}
