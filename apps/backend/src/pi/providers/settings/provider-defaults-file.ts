import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { applyEdits, modify, parseTree, visit } from "jsonc-parser";
import { replaceFile } from "../../../storage/atomic-file";
import { readVersionedFile } from "../../../storage/versioned-file";

type Settings = Record<string, unknown>;
type Changes = Partial<
  Record<"defaultProvider" | "defaultModel", string | undefined> & {
    enabledModels: string[] | undefined;
  }
>;
type PathChange = { path: string[]; value: unknown };

export class ProviderDefaultsChangedError extends Error {
  constructor() {
    super("Pi settings changed outside Goldfinch or project trust changed. Reload before saving.");
  }
}

export class ProviderDefaultsFileError extends Error {}

function parseSettings(text: string | null): Settings {
  if (text === null) return {};
  const contents = text.replace(/^\uFEFF/u, "");
  let settings: unknown;
  try {
    settings = JSON.parse(contents);
  } catch {
    throw new ProviderDefaultsFileError(
      "Pi settings contain invalid JSON. Fix the file before editing.",
    );
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings))
    throw new ProviderDefaultsFileError("Pi settings must contain a JSON object.");
  let depth = 0;
  let duplicate = false;
  const keys = new Set<string>();
  visit(contents, {
    onObjectBegin: () => {
      depth++;
    },
    onObjectEnd: () => {
      depth--;
    },
    onObjectProperty(name) {
      if (depth !== 1) return;
      if (keys.has(name)) duplicate = true;
      keys.add(name);
    },
  });
  if (duplicate)
    throw new ProviderDefaultsFileError(
      "Pi settings contain duplicate keys. Fix them before editing.",
    );
  return settings as Settings;
}

export function containsSettingsPath(text: string | null, path: string[]) {
  if (!path.length) throw new ProviderDefaultsFileError("A Pi setting path is required.");
  let node = parseTree((text ?? "{}").replace(/^\uFEFF/u, ""));
  for (const key of path) {
    if (!node || node.type !== "object")
      throw new ProviderDefaultsFileError("A Pi setting parent must be an object. Fix the file.");
    const properties = node.children?.filter((property) => property.children?.[0]?.value === key);
    if (properties && properties.length > 1)
      throw new ProviderDefaultsFileError("Pi settings contain duplicate keys. Fix the file.");
    if (!properties?.length) return false;
    node = properties[0]?.children?.[1];
  }
  return true;
}

export function createProviderDefaultsFiles() {
  let busy = false;
  async function current(path: string, revision: string) {
    const snapshot = await readVersionedFile(path);
    if (snapshot.revision !== revision) throw new ProviderDefaultsChangedError();
    return snapshot;
  }

  async function savePaths(
    path: string,
    revision: string,
    changes: PathChange[],
    observed: { path: string; revision: string }[] = [],
    beforeWrite: () => void = () => {},
  ) {
    if (busy) throw new ProviderDefaultsFileError("Another Pi settings change is in progress.");
    busy = true;
    try {
      const snapshot = await current(path, revision);
      for (const other of observed) await current(other.path, other.revision);
      parseSettings(snapshot.contents);
      let contents = snapshot.contents ?? "{}";
      const bom = contents.startsWith("\uFEFF") ? "\uFEFF" : "";
      contents = contents.slice(bom.length);
      for (const { path: settingPath, value } of changes) {
        const exists = containsSettingsPath(contents, settingPath);
        if (value === undefined && !exists) continue;
        contents = applyEdits(
          contents,
          modify(contents, settingPath, value, {
            formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
          }),
        );
      }
      contents = bom + contents;
      parseSettings(contents);
      await mkdir(dirname(snapshot.resolved), { recursive: true });
      for (const other of observed) await current(other.path, other.revision);
      await current(path, revision);
      beforeWrite();
      await replaceFile(snapshot.resolved, contents);
    } finally {
      busy = false;
    }
  }

  return {
    async load(path: string) {
      const snapshot = await readVersionedFile(path);
      let settings: Settings;
      try {
        settings = parseSettings(snapshot.contents);
      } catch (error) {
        if (error instanceof ProviderDefaultsFileError)
          throw new ProviderDefaultsFileError(`${error.message} File: ${path}`);
        throw error;
      }
      return {
        revision: snapshot.revision,
        resolved: snapshot.resolved,
        contents: snapshot.contents,
        settings,
      };
    },
    savePaths,
    async save(
      path: string,
      revision: string,
      changes: Changes,
      observed: { path: string; revision: string }[] = [],
      beforeWrite: () => void = () => {},
    ) {
      return savePaths(
        path,
        revision,
        Object.entries(changes).map(([key, value]) => ({ path: [key], value })),
        observed,
        beforeWrite,
      );
    },
  };
}
