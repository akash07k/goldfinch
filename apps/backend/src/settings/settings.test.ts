import { afterEach, describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { testTempRoot } from "../test-support/temp";
import { loadSettings, SettingsLoadError } from "./settings";

const fixtures: string[] = [];

async function fixture() {
  const directory = await mkdtemp(join(testTempRoot(), "goldfinch-settings-test-"));
  fixtures.push(directory);
  return directory;
}

afterEach(async () => {
  for (const directory of fixtures.splice(0)) {
    await rm(directory, { recursive: true });
  }
});

describe("settings storage", () => {
  it("persists partial accessibility preferences without changing the schema version", async () => {
    const root = await fixture();
    expect(dirname(root)).toBe(
      process.platform === "win32"
        ? "C:\\temp\\goldfinch"
        : resolve(import.meta.dir, "..", "..", "..", "..", "..", "temp", "goldfinch"),
    );
    const store = await loadSettings(root);
    const reading = { previewMode: "full" as const, transcriptLoadSize: 75 };
    const feedback = { periodicStatus: false, events: { queue: { sound: true } } };
    await store.save({ ...store.settings, reading, feedback });
    const reloaded = (await loadSettings(root)).settings;
    expect(reloaded.schemaVersion).toBe(1);
    expect(reloaded.reading).toEqual(reading);
    expect(reloaded.feedback).toEqual(feedback);
  });

  it("persists directory pins and individually ordered session pins", async () => {
    const root = await fixture();
    const store = await loadSettings(root);
    const navigation = {
      pinnedDirectories: ["C:\\project"],
      pinnedSessions: [
        { cwd: "C:\\project", sessionFile: "C:\\sessions\\second.jsonl" },
        { cwd: "C:\\project", sessionFile: "C:\\sessions\\first.jsonl" },
      ],
    };
    await store.save({ ...store.settings, navigation });
    const contents = await readFile(join(root, "settings.toml"), "utf8");
    expect(Bun.TOML.parse(contents)).toMatchObject({ navigation });
    expect((await loadSettings(root)).settings.navigation).toEqual(navigation);
  });

  it("creates defaults on first use and reloads a saved preference", async () => {
    const root = join(await fixture(), "data");
    const store = await loadSettings(root);
    expect(store.settings).toEqual({
      schemaVersion: 1,
      logging: { debug: false, fullPayload: false },
    });
    expect(Bun.TOML.parse(await readFile(join(root, "settings.toml"), "utf8"))).toEqual(
      store.settings,
    );

    await store.save({ schemaVersion: 1, logging: { debug: true } });
    expect((await loadSettings(root)).settings.logging.debug).toBe(true);
  });

  it.each([
    "schemaVersion = 2\n[logging]\ndebug = false\n",
    'schemaVersion = 1\n[logging]\ndebug = "false"\n',
    "schemaVersion = 1\n[logging]\ndebug = false\nunknown = 1\n",
    "schemaVersion = 1\nunknown = 1\n[logging]\ndebug = false\n",
    "this is not valid TOML",
  ])("rejects and preserves invalid settings %#", async (content) => {
    const root = await fixture();
    const path = join(root, "settings.toml");
    await writeFile(path, content);
    await rejects(
      loadSettings(root),
      (error: unknown) => error instanceof Error && error.message.includes(path),
    );
    expect(await readFile(path, "utf8")).toBe(content);
  });

  it("detects an external edit and preserves it and the pending preference", async () => {
    const root = await fixture();
    const path = join(root, "settings.toml");
    const store = await loadSettings(root);
    const original = await readFile(path, "utf8");
    const external = `${original}\n# edited outside Goldfinch\n`;
    const pending = { schemaVersion: 1 as const, logging: { debug: true } };
    await writeFile(path, external);

    await rejects(store.save(pending), /changed outside Goldfinch.*Quit and relaunch to load it\./);
    expect(await readFile(path, "utf8")).toBe(external);
    expect(store.settings.logging.debug).toBe(false);
    expect(pending.logging.debug).toBe(true);

    await writeFile(path, `\uFEFF${original}`);
    await rejects(store.save(pending), /changed/i);

    await writeFile(path, original);
    await store.save(pending);
    expect(store.settings.logging.debug).toBe(true);
  });

  it("reports invalid UTF-8 as invalid settings and preserves the file", async () => {
    const root = await fixture();
    const path = join(root, "settings.toml");
    const bytes = new Uint8Array([0xff]);
    await writeFile(path, bytes);
    await rejects(
      loadSettings(root),
      (error: unknown) =>
        error instanceof SettingsLoadError && error.kind === "invalid" && error.path === path,
    );
    expect(await readFile(path)).toEqual(Buffer.from(bytes));
  });

  it("only reloads a manual edit when settings are loaded again", async () => {
    const root = await fixture();
    const path = join(root, "settings.toml");
    const store = await loadSettings(root);
    await writeFile(path, "schemaVersion = 1\n[logging]\ndebug = true\n");

    expect(store.settings.logging.debug).toBe(false);
    expect((await loadSettings(root)).settings.logging.debug).toBe(true);
  });

  it.skipIf(process.platform !== "win32")(
    "preserves the original and permits retry when replacement fails",
    async () => {
      const root = await fixture();
      const path = join(root, "settings.toml");
      const store = await loadSettings(root);
      const original = await readFile(path, "utf8");
      const pending = { schemaVersion: 1 as const, logging: { debug: true } };
      await chmod(path, 0o444);
      try {
        await rejects(store.save(pending), /Cannot save settings/);
        expect(await readFile(path, "utf8")).toBe(original);
        expect(store.settings.logging.debug).toBe(false);
        expect(await readdir(root)).toEqual(["settings.toml"]);
      } finally {
        await chmod(path, 0o666);
      }

      await store.save(pending);
      expect((await loadSettings(root)).settings.logging.debug).toBe(true);
    },
  );

  it("rejects invalid saves without replacing the existing file", async () => {
    const root = await fixture();
    const path = join(root, "settings.toml");
    const store = await loadSettings(root);
    const original = await readFile(path, "utf8");

    await rejects(store.save({ schemaVersion: 1, logging: { debug: "yes" } }));
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it("reports an unusable data root without changing the existing file", async () => {
    const root = await fixture();
    const blocked = join(root, "not-a-directory");
    await writeFile(blocked, "keep");
    await rejects(
      loadSettings(blocked),
      (error: unknown) => error instanceof SettingsLoadError && error.kind === "io",
    );
    expect(await readFile(blocked, "utf8")).toBe("keep");
  });
});
