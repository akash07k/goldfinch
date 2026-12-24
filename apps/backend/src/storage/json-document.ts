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

// jsonc-parser appends a new entry ahead of the last entry's same-line comment.
function modifyKeepingComment(contents: string, { path, value }: JsonEdit): string {
  const apply = (text: string) =>
    applyEdits(
      text,
      modify(text, path, value, {
        formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
      }),
    );
  const root = parseTree(contents);
  if (!root || value === undefined || findNodeAtLocation(root, path)) return apply(contents);
  let depth = path.length - 1;
  while (depth > 0 && !findNodeAtLocation(root, path.slice(0, depth))) depth -= 1;
  const parent = path.slice(0, depth);
  const container = findNodeAtLocation(root, parent);
  const last = container?.children?.at(-1);
  if (!container || !last) return apply(contents);
  const end = last.offset + last.length;
  const match = /^([ \t]*,)?([ \t]*(?:\/\/[^\r\n]*|\/\*[^\r\n]*?\*\/))(?=[ \t]*\r?\n)/u.exec(
    contents.slice(end),
  );
  const comment = match?.[2];
  if (!comment) return apply(contents);
  const start = end + (match[1]?.length ?? 0);
  const result = apply(contents.slice(0, start) + contents.slice(start + comment.length));
  const key: unknown =
    container.type === "object" ? last.children?.[0]?.value : (container.children?.length ?? 0) - 1;
  const tree = parseTree(result);
  const previous =
    tree && (typeof key === "string" || typeof key === "number")
      ? findNodeAtLocation(tree, [...parent, key])
      : undefined;
  if (!previous) return apply(contents);
  const comma = result.indexOf(",", previous.offset + previous.length) + 1;
  return result.slice(0, comma) + comment + result.slice(comma);
}

export function editJsonDocument(text: string, changes: JsonEdit[]): string {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  let contents = text.slice(bom.length);
  for (const change of changes) {
    if (change.value === undefined) {
      const root = parseTree(contents);
      if (!root || !findNodeAtLocation(root, change.path)) throw new JsonEntryMissingError();
    }
    contents = modifyKeepingComment(contents, change);
  }
  return bom + contents;
}
