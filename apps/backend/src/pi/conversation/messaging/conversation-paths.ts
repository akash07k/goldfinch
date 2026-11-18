import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";

export async function suggestPaths(cwd: string, prefix: string) {
  const separator = Math.max(prefix.lastIndexOf("/"), prefix.lastIndexOf("\\"));
  const base = prefix.slice(0, separator + 1);
  const name = prefix.slice(separator + 1).toLowerCase();
  const expanded =
    base === "~/" || base === "~\\"
      ? homedir()
      : base.startsWith("~/") || base.startsWith("~\\")
        ? resolve(homedir(), base.slice(2))
        : resolve(cwd, base);
  const entries = await readdir(expanded, { withFileTypes: true });
  const results = await Promise.all(
    entries
      .filter((entry) => entry.name.toLowerCase().startsWith(name))
      .map(async (entry) => {
        const path = `${base}${entry.name}`;
        let directory: boolean;
        try {
          directory = entry.isSymbolicLink()
            ? (await stat(resolve(expanded, entry.name))).isDirectory()
            : entry.isDirectory();
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          return { warning: `Cannot inspect ${path}: ${detail}` };
        }
        return {
          item: {
            path: `${path}${directory ? (base.includes("\\") ? "\\" : "/") : ""}`,
            directory,
          },
        };
      }),
  );
  return {
    items: results
      .flatMap((result) => (result.item ? [result.item] : []))
      .sort((a, b) => Number(b.directory) - Number(a.directory) || a.path.localeCompare(b.path)),
    warnings: results.flatMap((result) => (result.warning ? [result.warning] : [])),
  };
}
