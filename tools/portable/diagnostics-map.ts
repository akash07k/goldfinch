import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

type SourceMap = {
  version?: unknown;
  sources?: unknown;
  mappings?: unknown;
};

function containsControlCharacters(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

async function findMaps(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await findMaps(path)));
    else if (entry.isFile() && entry.name.endsWith(".js.map")) found.push(path);
  }
  return found.sort();
}

export async function compactDiagnosticsMaps(frontendDirectory: string, output: string) {
  const root = resolve(frontendDirectory);
  const paths = await findMaps(root);
  if (paths.length === 0) throw new Error(`No frontend source maps found in ${root}`);
  const assets = [];
  for (const path of paths) {
    const map: SourceMap = JSON.parse(await readFile(path, "utf8"));
    if (
      map.version !== 3 ||
      !Array.isArray(map.sources) ||
      !map.sources.every(
        (source) =>
          typeof source === "string" &&
          !containsControlCharacters(source) &&
          !isAbsolute(source) &&
          !/^[a-zA-Z]:[\\/]/u.test(source) &&
          !/^[a-zA-Z][a-zA-Z\d+.-]*:/u.test(source),
      ) ||
      typeof map.mappings !== "string"
    ) {
      throw new Error(`Invalid frontend source map: ${path}`);
    }
    const asset = relative(root, path)
      .replace(/\.map$/u, "")
      .replaceAll("\\", "/");
    assets.push({
      asset: `/${asset}`,
      version: 3,
      sources: map.sources.map((source: string) => source.replaceAll("\\", "/")),
      mappings: map.mappings,
    });
  }
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ formatVersion: 1, assets }));
  for (const path of paths) await rm(path);
  return output;
}
