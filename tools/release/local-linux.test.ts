import { expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const linuxTest = process.platform === "linux" && process.arch === "x64" ? it : it.skip;

linuxTest("selects the required Bun version without accepting an incorrect version", async () => {
  const root = await mkdtemp(join(tmpdir(), "goldfinch-wsl-tools-test-"));
  try {
    const localBin = join(root, ".local", "bin");
    const bunBin = join(root, ".bun", "bin");
    const tools = join(root, "tools");
    await Promise.all(
      [localBin, bunBin, tools].map((directory) => mkdir(directory, { recursive: true })),
    );
    const executable = async (path: string, content: string) => {
      await writeFile(path, `#!/bin/sh\n${content}\n`);
      await chmod(path, 0o755);
    };
    await executable(join(tools, "wslpath"), "exit 0");
    const run = () =>
      Bun.spawnSync(["bash", join(import.meta.dir, "local-linux.sh"), "--check"], {
        env: { ...process.env, HOME: root, PATH: `${tools}:${process.env.PATH ?? ""}` },
        stdout: "pipe",
        stderr: "pipe",
      });

    await executable(join(localBin, "bun"), 'echo "1.4.5"');
    await executable(join(bunBin, "bun"), 'echo "1.5.0"');
    expect(run().exitCode).toBe(0);

    await executable(join(localBin, "bun"), 'echo "1.5.0"');
    await executable(join(bunBin, "bun"), 'echo "1.4.5"');
    expect(run().exitCode).toBe(0);

    await executable(join(localBin, "bun"), 'echo "1.4.5"');
    expect(run().exitCode).not.toBe(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
