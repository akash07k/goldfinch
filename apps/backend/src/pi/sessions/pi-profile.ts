import { constants } from "node:fs";
import { access, mkdir, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { PiProfile } from "contracts";

async function assertDirectory(path: string) {
  if (!isAbsolute(path)) throw new Error("The Pi profile directory must be an absolute path.");
  try {
    if (!(await stat(path)).isDirectory()) throw new Error("Not a directory.");
    await access(path, constants.R_OK | constants.W_OK);
  } catch (cause) {
    throw new Error(`Cannot access Pi profile directory: ${path}`, { cause });
  }
}

export async function validateProfileChoice(profile: PiProfile) {
  if (profile.kind === "directory") await assertDirectory(profile.path);
}

export async function activatePiProfile(dataRoot: string, choice: PiProfile) {
  const environment = process.env.PI_CODING_AGENT_DIR;
  const overridden = Boolean(environment);
  const directory = overridden
    ? getAgentDir()
    : choice.kind === "shared"
      ? getAgentDir()
      : choice.kind === "managed"
        ? join(dataRoot, "pi-profile")
        : choice.path;
  if (overridden || choice.kind === "directory")
    await assertDirectory(overridden ? resolve(directory) : directory);
  if (!overridden && choice.kind === "managed") {
    await mkdir(directory, { recursive: true });
    await assertDirectory(directory);
  }
  const activeDirectory = resolve(directory);
  const applied = !overridden && choice.kind !== "shared";
  if (applied) process.env.PI_CODING_AGENT_DIR = activeDirectory;
  return {
    activeDirectory,
    overridden,
    startupChoice: choice,
    release() {
      if (applied && process.env.PI_CODING_AGENT_DIR === activeDirectory) {
        if (environment === undefined) delete process.env.PI_CODING_AGENT_DIR;
        else process.env.PI_CODING_AGENT_DIR = environment;
      }
    },
  };
}
