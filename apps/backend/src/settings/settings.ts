import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  defaultSettings,
  SettingsValidationError,
  type Settings,
  validateSettings,
} from "contracts";
import { isErrorCode, readUtf8, replaceFile } from "../storage/atomic-file";

export class SettingsLoadError extends Error {
  constructor(
    readonly kind: "invalid" | "io",
    readonly path: string,
    readonly reason: string,
    cause: unknown,
  ) {
    super(`${reason} (${path})`, { cause });
  }
}

export class SettingsChangedError extends Error {
  constructor(path: string) {
    // Settings are read once at startup, so only a restart picks up the external edit.
    super(`Settings changed outside Goldfinch: ${path}. Quit and relaunch to load it.`);
  }
}

async function readContents(path: string): Promise<string> {
  try {
    return await readUtf8(path);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new SettingsLoadError(
      "invalid",
      path,
      "The settings file contains invalid UTF-8.",
      error,
    );
  }
}

function parseContents(path: string, contents: string): Settings {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(contents);
  } catch (error) {
    throw new SettingsLoadError(
      "invalid",
      path,
      "The settings file has invalid TOML syntax.",
      error,
    );
  }
  try {
    return validateSettings(parsed);
  } catch (error) {
    if (!(error instanceof SettingsValidationError)) throw error;
    throw new SettingsLoadError("invalid", path, error.reason, error);
  }
}

export async function loadSettings(dataRoot: string) {
  const path = join(dataRoot, "settings.toml");
  let contents: string;
  try {
    await mkdir(dataRoot, { recursive: true });
    try {
      contents = await readContents(path);
    } catch (error) {
      if (!isErrorCode(error, "ENOENT")) throw error;
      try {
        await writeFile(path, Bun.TOML.stringify(defaultSettings), { flag: "wx" });
      } catch (createError) {
        if (!isErrorCode(createError, "EEXIST")) throw createError;
      }
      contents = await readContents(path);
    }
  } catch (error) {
    if (error instanceof SettingsLoadError) throw error;
    throw new SettingsLoadError("io", path, "Cannot read or create settings.", error);
  }

  let settings = parseContents(path, contents);
  let saving = false;
  return {
    get settings(): Settings {
      return structuredClone(settings);
    },
    async save(value: unknown): Promise<Settings> {
      if (saving) throw new Error(`A settings save is already in progress: ${path}`);
      saving = true;
      try {
        const next = structuredClone(validateSettings(value));
        const nextContents = Bun.TOML.stringify(next);
        if ((await readContents(path)) !== contents) {
          throw new SettingsChangedError(path);
        }

        await replaceFile(path, nextContents);
        contents = nextContents;
        settings = structuredClone(next);
        return structuredClone(settings);
      } catch (error) {
        if (error instanceof SettingsChangedError) throw error;
        throw new Error(`Cannot save settings at ${path}: ${String(error)}`, { cause: error });
      } finally {
        saving = false;
      }
    },
  };
}
