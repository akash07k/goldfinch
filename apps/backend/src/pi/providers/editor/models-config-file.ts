import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { parse, visit, type ParseError } from "jsonc-parser";
import { replaceFile } from "../../../storage/atomic-file";
import {
  editJsonDocument,
  hasDuplicateJsonKeys,
  JsonEntryMissingError,
  type Json,
  type JsonEdit,
} from "../../../storage/json-document";
import { FileTargetUnavailableError, readVersionedFile } from "../../../storage/versioned-file";

export type { Json } from "../../../storage/json-document";
type Config = { providers: Record<string, Json>; [key: string]: Json };

export type ModelsConfigEdit = JsonEdit;

export class ModelsConfigError extends Error {}

export class ModelsConfigChangedError extends ModelsConfigError {
  constructor() {
    super("Pi's models.json changed outside Goldfinch. Reload before saving.");
  }
}

export class ModelsConfigCommentError extends ModelsConfigError {
  constructor() {
    super("This change would remove a comment from models.json. Edit that comment manually first.");
  }
}

function parseConfig(text: string): Config {
  const contents = text.replace(/^\uFEFF/u, "");
  const errors: ParseError[] = [];
  // Pi accepts trailing commas.
  const value: unknown = parse(contents, errors, { allowTrailingComma: true });
  if (errors.length)
    throw new ModelsConfigError("Pi's models.json contains invalid JSON or comments.");
  if (hasDuplicateJsonKeys(contents))
    throw new ModelsConfigError(
      "Pi's models.json contains duplicate keys. Resolve them before editing.",
    );
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    ("providers" in value &&
      (typeof value.providers !== "object" ||
        value.providers === null ||
        Array.isArray(value.providers)))
  ) {
    throw new ModelsConfigError("Pi's models.json must contain a providers object.");
  }
  return { ...value, providers: "providers" in value ? value.providers : {} } as Config;
}

// jsonc-parser can leave a stray comma behind when it removes the last entry.
function dropTrailingCommas(text: string): string {
  return text.replace(
    /("(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/)|,(?=(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*[}\]])/gu,
    (_, kept: string | undefined) => kept ?? "",
  );
}

function comments(text: string): string[] {
  const found: string[] = [];
  const contents = text.replace(/^\uFEFF/u, "");
  visit(contents, {
    onComment: (offset, length) => {
      found.push(contents.slice(offset, offset + length));
    },
  });
  return found.sort();
}

async function read(path: string) {
  try {
    return await readVersionedFile(path);
  } catch (error) {
    if (error instanceof FileTargetUnavailableError)
      throw new ModelsConfigError("Pi's models.json link target is unavailable.");
    throw error;
  }
}

export async function loadModelsConfig(
  path: string,
): Promise<{ revision: string; config: Config }> {
  const current = await read(path);
  return {
    revision: current.revision,
    config: current.contents === null ? { providers: {} } : parseConfig(current.contents),
  };
}

export async function saveModelsConfig(
  path: string,
  revision: string,
  changes: ModelsConfigEdit[],
): Promise<void> {
  const current = await read(path);
  if (current.revision !== revision) throw new ModelsConfigChangedError();
  let contents = current.contents ?? '{\n  "providers": {}\n}\n';
  parseConfig(contents);
  const originalComments = comments(contents);
  try {
    contents = editJsonDocument(dropTrailingCommas(contents), changes);
  } catch (error) {
    if (error instanceof JsonEntryMissingError)
      throw new ModelsConfigError("The requested models.json entry does not exist.");
    throw error;
  }
  parseConfig(contents);
  if (JSON.stringify(comments(contents)) !== JSON.stringify(originalComments))
    throw new ModelsConfigCommentError();
  await mkdir(dirname(current.resolved), { recursive: true });
  if ((await read(path)).revision !== revision) throw new ModelsConfigChangedError();
  await replaceFile(current.resolved, contents);
}
