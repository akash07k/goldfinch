import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function testTempRoot() {
  const root =
    process.platform === "win32"
      ? "C:\\temp\\goldfinch"
      : resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "temp", "goldfinch");
  mkdirSync(root, { recursive: true });
  return root;
}

export function isolateTestTemp() {
  const keys = ["TMPDIR", "TEMP", "TMP"] as const;
  const previous = keys.map((key) => process.env[key]);
  const root = testTempRoot();
  for (const key of keys) process.env[key] = root;
  return () => {
    keys.forEach((key, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  };
}

export async function inTestDirectory<T>(directory: string, operation: () => Promise<T>) {
  const previous = process.cwd();
  process.chdir(directory);
  try {
    return await operation();
  } finally {
    process.chdir(previous);
  }
}
