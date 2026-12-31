import { afterEach, expect, it, spyOn } from "bun:test";
import { rejects } from "node:assert/strict";
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../test-support/temp";
import { replaceFile } from "./atomic-file";

const fixtures: string[] = [];
afterEach(async () => {
  for (const root of fixtures.splice(0)) await fs.rm(root, { recursive: true });
});

async function targetFile() {
  const root = await fs.mkdtemp(join(testTempRoot(), "goldfinch-atomic-test-"));
  fixtures.push(root);
  const target = join(root, "settings.json");
  await fs.writeFile(target, "original");
  return { root, target };
}

it("removes a partial staging file when its initial write fails", async () => {
  const { root, target } = await targetFile();
  const open = fs.open;
  const failure = new Error("Write failed");
  const spy = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
    const file = await open(path, flags, mode);
    const write = file.writeFile.bind(file);
    spyOn(file, "writeFile").mockImplementation(async () => {
      await write("partial");
      throw failure;
    });
    return file;
  });
  try {
    await rejects(replaceFile(target, "replacement"), (error) => error === failure);
  } finally {
    spy.mockRestore();
  }
  expect(await fs.readFile(target, "utf8")).toBe("original");
  expect(await fs.readdir(root)).toEqual(["settings.json"]);
});

it("preserves the original if syncing a durable replacement fails", async () => {
  const { root, target } = await targetFile();
  const open = fs.open;
  const failure = new Error("Sync failed");
  const spy = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
    const file = await open(path, flags, mode);
    spyOn(file, "sync").mockRejectedValue(failure);
    return file;
  });
  try {
    await rejects(replaceFile(target, "replacement", { sync: true }), (error) => error === failure);
  } finally {
    spy.mockRestore();
  }
  expect(await fs.readFile(target, "utf8")).toBe("original");
  expect(await fs.readdir(root)).toEqual(["settings.json"]);
});

it("removes the staging file and preserves the original when rename fails", async () => {
  const { root, target } = await targetFile();
  const failure = new Error("Rename failed");
  const spy = spyOn(fs, "rename").mockRejectedValue(failure);
  try {
    await rejects(replaceFile(target, "replacement"), (error) => error === failure);
  } finally {
    spy.mockRestore();
  }
  expect(await fs.readFile(target, "utf8")).toBe("original");
  expect(await fs.readdir(root)).toEqual(["settings.json"]);
});

it("preserves the original if the before-replace check fails", async () => {
  const { root, target } = await targetFile();
  const failure = new Error("Target changed");
  await rejects(
    replaceFile(target, "replacement", {
      async beforeReplace() {
        throw failure;
      },
    }),
    (error) => error === failure,
  );
  expect(await fs.readFile(target, "utf8")).toBe("original");
  expect(await fs.readdir(root)).toEqual(["settings.json"]);
});

it("preserves write and close failures while removing the staging file", async () => {
  const { root, target } = await targetFile();
  const failure = new Error("Write failed");
  const closeFailure = new Error("Close failed");
  const open = fs.open;
  const spy = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
    const file = await open(path, flags, mode);
    const close = file.close.bind(file);
    spyOn(file, "writeFile").mockRejectedValue(failure);
    spyOn(file, "close").mockImplementation(async () => {
      await close();
      throw closeFailure;
    });
    return file;
  });
  try {
    let result: unknown;
    try {
      await replaceFile(target, "replacement");
    } catch (error) {
      result = error;
    }
    if (!(result instanceof AggregateError)) throw new Error("Expected both failures");
    expect(result.errors).toEqual([failure, closeFailure]);
  } finally {
    spy.mockRestore();
  }
  expect(await fs.readFile(target, "utf8")).toBe("original");
  expect(await fs.readdir(root)).toEqual(["settings.json"]);
});

it("reports both the original and cleanup failures", async () => {
  const { root, target } = await targetFile();
  const failure = new Error("Rename failed");
  const cleanupFailure = new Error("Cleanup failed");
  const rename = spyOn(fs, "rename").mockRejectedValue(failure);
  const unlink = spyOn(fs, "unlink").mockRejectedValue(cleanupFailure);
  try {
    let result: unknown;
    try {
      await replaceFile(target, "replacement");
    } catch (error) {
      result = error;
    }
    if (!(result instanceof AggregateError)) throw new Error("Expected both failures");
    expect(result.errors).toEqual([failure, cleanupFailure]);
    expect(result.message).toContain("Rename failed");
    expect(result.message).toContain("Cleanup failed");
    expect(result.message).toContain("temporary file");
  } finally {
    rename.mockRestore();
    unlink.mockRestore();
  }
  expect(await fs.readFile(target, "utf8")).toBe("original");
  expect(await fs.readdir(root)).toHaveLength(2);
});

it("does not remove a staging path it could not create", async () => {
  const { root, target } = await targetFile();
  const failure = Object.assign(new Error("Already exists"), { code: "EEXIST" });
  const open = spyOn(fs, "open").mockRejectedValue(failure);
  const unlink = spyOn(fs, "unlink");
  try {
    await rejects(replaceFile(target, "replacement"), (error) => error === failure);
    expect(unlink).not.toHaveBeenCalled();
  } finally {
    open.mockRestore();
    unlink.mockRestore();
  }
  expect(await fs.readFile(target, "utf8")).toBe("original");
  expect(await fs.readdir(root)).toEqual(["settings.json"]);
});

it.skipIf(process.platform !== "linux")(
  "preserves the current mode when replacing a file",
  async () => {
    const { root, target } = await targetFile();
    const previous = process.umask(0);
    try {
      await fs.chmod(target, 0o600);
      await replaceFile(target, "replacement", {
        async beforeReplace() {
          const staging = (await fs.readdir(root)).find((name) => name.endsWith(".tmp"));
          if (!staging) throw new Error("Missing staging file");
          expect((await fs.stat(join(root, staging))).mode & 0o777).toBe(0o600);
          await fs.chmod(target, 0o400);
        },
      });
      expect((await fs.stat(target)).mode & 0o777).toBe(0o400);
      expect(await fs.readFile(target, "utf8")).toBe("replacement");
    } finally {
      process.umask(previous);
    }
  },
);

it.skipIf(process.platform !== "linux")("uses the umask for a new replacement target", async () => {
  const { root, target } = await targetFile();
  await fs.unlink(target);
  const previous = process.umask(0o027);
  try {
    await replaceFile(target, "new");
    expect((await fs.stat(target)).mode & 0o777).toBe(0o640);
    expect(await fs.readdir(root)).toEqual(["settings.json"]);
  } finally {
    process.umask(previous);
  }
});

it.skipIf(process.platform === "win32")(
  "preserves the original and removes staging when applying its mode fails",
  async () => {
    const { root, target } = await targetFile();
    const failure = new Error("Cannot apply mode");
    const open = fs.open;
    const spy = spyOn(fs, "open").mockImplementation(async (path, flags, mode) => {
      const file = await open(path, flags, mode);
      spyOn(file, "chmod").mockRejectedValue(failure);
      return file;
    });
    try {
      await rejects(replaceFile(target, "replacement"), (error) => error === failure);
    } finally {
      spy.mockRestore();
    }
    expect(await fs.readFile(target, "utf8")).toBe("original");
    expect(await fs.readdir(root)).toEqual(["settings.json"]);
  },
);

it.skipIf(process.platform === "win32")(
  "preserves the original when reading its mode fails",
  async () => {
    const { root, target } = await targetFile();
    const failure = Object.assign(new Error("Cannot read mode"), { code: "EACCES" });
    const stat = spyOn(fs, "stat").mockRejectedValue(failure);
    try {
      await rejects(replaceFile(target, "replacement"), (error) => error === failure);
    } finally {
      stat.mockRestore();
    }
    expect(await fs.readFile(target, "utf8")).toBe("original");
    expect(await fs.readdir(root)).toEqual(["settings.json"]);
  },
);
