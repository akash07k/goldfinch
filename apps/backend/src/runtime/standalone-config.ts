import { writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isErrorCode, readUtf8 } from "../storage/atomic-file";

const defaults = {
  host: "0.0.0.0",
  port: 9191,
  dataDir: "data",
  browserOrigins: [] as string[],
};

type StandaloneConfig = typeof defaults & { frontend?: string; soundsDir?: string };

function text(value: unknown, key: string): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error(`${key} must be a nonempty string.`);
  return value;
}

function port(value: unknown, key: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65535)
    throw new Error(`${key} must be an integer from 1 to 65535.`);
  return value;
}

function browserOrigin(value: string) {
  if (!/^https?:\/\/[^/?#]+\/?$/i.test(value))
    throw new Error("A browser origin must be an HTTP or HTTPS origin without a path.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("A browser origin must be an HTTP or HTTPS origin without a path.");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.href.includes("?") ||
    url.href.includes("#")
  ) {
    throw new Error("A browser origin must be an HTTP or HTTPS origin without a path.");
  }
  return url.origin;
}

function origins(value: unknown, key: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${key} must be an array of browser origins.`);
  return [...new Set(value.map((item) => browserOrigin(text(item, key))))];
}

function configPath(root: string, value: string, key: string) {
  if (process.platform === "win32" && /^[a-z]:(?![\\/])/i.test(value))
    throw new Error(`${key} cannot be a drive-relative path.`);
  return resolve(root, value);
}

function validateConfig(value: unknown): StandaloneConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error("The configuration must be a TOML table.");
  const config: StandaloneConfig = { ...defaults, browserOrigins: [] };
  for (const [key, entry] of Object.entries(value)) {
    switch (key) {
      case "host":
      case "dataDir":
      case "frontend":
      case "soundsDir":
        config[key] = text(entry, key);
        break;
      case "port":
        config.port = port(entry, key);
        break;
      case "browserOrigins":
        config.browserOrigins = origins(entry, key);
        break;
      default:
        throw new Error(`Unknown configuration key: ${key}.`);
    }
  }
  return config;
}

async function loadConfig(path: string): Promise<StandaloneConfig> {
  let contents: string;
  try {
    try {
      contents = await readUtf8(path);
    } catch (error) {
      if (!isErrorCode(error, "ENOENT")) throw error;
      try {
        await writeFile(path, Bun.TOML.stringify(defaults), { flag: "wx" });
      } catch (creationError) {
        if (!isErrorCode(creationError, "EEXIST")) throw creationError;
      }
      contents = await readUtf8(path);
    }
  } catch (error) {
    throw new Error(`Cannot read or create configuration ${path}: ${String(error)}`, {
      cause: error,
    });
  }
  try {
    return validateConfig(Bun.TOML.parse(contents));
  } catch (error) {
    throw new Error(`Invalid configuration ${path}: ${String(error)}`, { cause: error });
  }
}

export async function parseStandaloneOptions(args: string[], executableDirectory: string) {
  if (!isAbsolute(executableDirectory))
    throw new Error("The executable directory must be absolute.");
  const { values } = parseArgs({
    args,
    strict: true,
    options: {
      host: { type: "string" },
      port: { type: "string" },
      "data-dir": { type: "string" },
      frontend: { type: "string" },
      "sounds-dir": { type: "string" },
      "browser-origin": { type: "string", multiple: true },
    },
  });
  const file = join(executableDirectory, "config.toml");
  const config = await loadConfig(file);
  const dataRoot = configPath(executableDirectory, config.dataDir, `${file} dataDir`);
  const frontend = configPath(executableDirectory, config.frontend ?? "web", `${file} frontend`);
  const soundsDirectory = configPath(
    executableDirectory,
    config.soundsDir ?? "sounds",
    `${file} soundsDir`,
  );
  const cliPort = values.port;
  if (cliPort !== undefined && !/^[1-9]\d{0,4}$/.test(cliPort))
    throw new Error("--port must be an integer from 1 to 65535.");
  return {
    hostname: values.host === undefined ? config.host : text(values.host, "--host"),
    port: cliPort === undefined ? config.port : port(Number(cliPort), "--port"),
    dataRoot:
      values["data-dir"] === undefined
        ? dataRoot
        : configPath(executableDirectory, text(values["data-dir"], "--data-dir"), "--data-dir"),
    frontend:
      values.frontend === undefined
        ? frontend
        : configPath(executableDirectory, text(values.frontend, "--frontend"), "--frontend"),
    soundsDirectory:
      values["sounds-dir"] === undefined
        ? soundsDirectory
        : configPath(
            executableDirectory,
            text(values["sounds-dir"], "--sounds-dir"),
            "--sounds-dir",
          ),
    browserOrigins:
      values["browser-origin"] === undefined
        ? config.browserOrigins
        : origins(values["browser-origin"], "--browser-origin"),
  };
}
