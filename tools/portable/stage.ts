import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

type Source = { name: string; path: string };

type PortableArtifacts = {
  shell: string;
  backend: string;
  speech: string;
  resources: { template: string; output: string };
  license: string;
  credits: string;
  appVersion: string;
  bunVersion: string;
};

export async function stageEmbeddedFrontend(
  destination: string,
  frontend: string,
  bootstrap: string,
) {
  await cp(frontend, destination, { recursive: true });
  for (const name of await readdir(bootstrap)) {
    await cp(join(bootstrap, name), join(destination, name), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  }
}

export async function stageResources(destination: string, assets: Source[]) {
  for (const asset of assets) {
    const metadata = await stat(asset.path);
    if (!metadata.isFile() && !metadata.isDirectory()) {
      throw new Error(`Required package asset is not a file or directory: ${asset.path}`);
    }
    const target = join(destination, asset.name);
    await mkdir(dirname(target), { recursive: true });
    await cp(asset.path, target, { recursive: true, dereference: true });
  }
}

async function copyResources(template: string, output: string, destination: string) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(template, { withFileTypes: true })) {
    const source = join(output, entry.name);
    const target = join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyResources(join(template, entry.name), source, target);
    } else if (entry.isFile()) {
      await copyFile(source, target);
    } else {
      throw new Error(`Unsupported resource entry: ${join(template, entry.name)}`);
    }
  }
}

export async function stagePortable(destination: string, artifacts: PortableArtifacts) {
  const { shell, backend, speech, license, credits } = artifacts;
  const speechLibrary = join(speech, "prism.dll");
  const speechManifest = join(speech, "speech.manifest");
  for (const path of [shell, backend, speechLibrary, speechManifest, license, credits]) {
    if (!(await stat(path)).isFile()) throw new Error(`Required package file is missing: ${path}`);
  }
  await mkdir(dirname(destination), { recursive: true });
  const stage = await mkdtemp(join(dirname(destination), ".goldfinch-stage-"));
  try {
    await mkdir(join(stage, "app", "backend"), { recursive: true });
    await copyFile(artifacts.shell, join(stage, "Goldfinch.exe"));
    await copyFile(artifacts.backend, join(stage, "backend.exe"));
    await mkdir(join(stage, "speech"));
    await copyFile(speechLibrary, join(stage, "speech", "prism.dll"));
    await copyFile(speechManifest, join(stage, "speech", "speech.manifest"));
    await copyFile(artifacts.license, join(stage, "LICENSE"));
    await copyFile(artifacts.credits, join(stage, "CREDITS.md"));
    await copyResources(artifacts.resources.template, artifacts.resources.output, stage);
    await writeFile(
      join(stage, "app", "manifest.json"),
      JSON.stringify({
        formatVersion: 1,
        nativeApiVersion: 1,
        appVersion: artifacts.appVersion,
        bunVersion: artifacts.bunVersion,
      }),
    );

    await mkdir(destination, { recursive: true });
    await rm(join(destination, "app", "manifest.json"), { force: true });
    await copyFile(join(stage, "Goldfinch.exe"), join(destination, "Goldfinch.exe"));
    await writeFile(join(destination, "portable"), "");
    for (const entry of await readdir(destination)) {
      if (!["data", "Goldfinch.exe", "portable"].includes(entry)) {
        await rm(join(destination, entry), { recursive: true, force: true });
      }
    }
    const entries = (await readdir(stage)).filter(
      (entry) => entry !== "Goldfinch.exe" && entry !== "app",
    );
    for (const entry of [...entries, "app"]) {
      const target = join(destination, entry);
      await rm(target, { recursive: true, force: true });
      await rename(join(stage, entry), target);
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
