import { readFile } from "node:fs/promises";
import { dirname, join, parse, resolve } from "node:path";

type Package = { name?: string; version?: string; dependencies?: Record<string, string> };

export function cargoTargetDirectory(root: string, env: NodeJS.ProcessEnv) {
  return resolve(root, env.CARGO_TARGET_DIR || "target");
}

export function releaseBuildEnvironment(
  env: NodeJS.ProcessEnv,
  prefixes: string[],
): NodeJS.ProcessEnv {
  const paths = [...new Set(prefixes)];
  if (paths.some((path) => path.includes("=") || path.includes('"') || path.includes("\x1f"))) {
    throw new Error("Cannot remap a build path containing an equals sign, quote, or separator.");
  }
  const rustFlags = env.CARGO_ENCODED_RUSTFLAGS
    ? env.CARGO_ENCODED_RUSTFLAGS.split("\x1f")
    : (env.RUSTFLAGS?.trim().split(/\s+/).filter(Boolean) ?? []);
  const nativeFlags = [
    "/experimental:deterministic",
    ...paths.map((path) => `"/pathmap:${path.replaceAll("\\", "/")}=/build"`),
  ].join(" ");
  const clFlags = [env._CL_, nativeFlags, "/Z7"].filter(Boolean).join(" ");
  if (clFlags.length > 1024) {
    throw new Error("Cannot remap build paths: MSVC _CL_ exceeds its 1024-character limit.");
  }
  return {
    ...env,
    CARGO_ENCODED_RUSTFLAGS: [
      ...rustFlags,
      // These flags replace the ones in .cargo/config.toml.
      "-Clink-arg=/DEBUG:NONE",
      ...paths.map((path) => `--remap-path-prefix=${path}=/build`),
    ].join("\x1f"),
    // CMake's compiler probe otherwise writes a PDB into the remapped path.
    _CL_: clFlags,
  };
}

export async function readAppVersion(root: string) {
  const manifest = Bun.TOML.parse(
    await readFile(join(root, "apps", "desktop", "src-tauri", "Cargo.toml"), "utf8"),
  ) as { package?: { version?: unknown } };
  const version = manifest.package?.version;
  if (typeof version !== "string" || !Bun.semver.satisfies(version, version)) {
    throw new Error("The desktop Cargo manifest must contain a valid package version.");
  }
  return version;
}

export async function validateWorkspace(root: string) {
  for (const parts of [
    ["apps", "backend"],
    ["packages", "contracts"],
  ]) {
    const workspace = join(...parts);
    const manifestPath = join(root, workspace, "package.json");
    const manifest: Package = JSON.parse(await readFile(manifestPath, "utf8"));
    for (const [name, required] of Object.entries(manifest.dependencies ?? {})) {
      if (required.startsWith("workspace:")) continue;
      let entry: string;
      try {
        entry = Bun.resolveSync(name, manifestPath);
      } catch (cause) {
        throw new Error(
          `Cannot use the installed ${name} dependency for ${workspace}. Run the frozen-lockfile workspace setup and retry.`,
          { cause },
        );
      }
      let directory = dirname(entry);
      const filesystemRoot = parse(directory).root;
      let installed: Package | undefined;
      while (directory !== filesystemRoot) {
        let text: string | undefined;
        try {
          text = await readFile(join(directory, "package.json"), "utf8");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
            throw error;
          }
        }
        if (text) {
          const candidate: Package = JSON.parse(text);
          if (candidate.name === name) {
            installed = candidate;
            break;
          }
        }
        directory = dirname(directory);
      }
      if (!installed?.version || !Bun.semver.satisfies(installed.version, required)) {
        throw new Error(
          `Expected ${name} ${required}, found ${installed?.version ?? "no package"}. Run the frozen-lockfile workspace setup and retry.`,
        );
      }
    }
  }
}
