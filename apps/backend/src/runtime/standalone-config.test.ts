import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { testTempRoot } from "../test-support/temp";
import { parseStandaloneOptions } from "./standalone-config";

const fixtures: string[] = [];

async function fixture() {
  const root = await mkdtemp(join(testTempRoot(), "goldfinch-standalone-config-"));
  fixtures.push(root);
  return root;
}

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

it("creates a default config beside the executable and uses its defaults", async () => {
  const root = await fixture();
  const options = await parseStandaloneOptions([], root);
  expect(options).toEqual({
    hostname: "0.0.0.0",
    port: 9191,
    dataRoot: join(root, "data"),
    frontend: join(root, "web"),
    soundsDirectory: join(root, "sounds"),
    browserOrigins: [],
  });
  const config = Bun.TOML.parse(await readFile(join(root, "config.toml"), "utf8"));
  expect(config).toEqual({
    host: "0.0.0.0",
    port: 9191,
    dataDir: "data",
    browserOrigins: [],
  });
});

it("applies temporary command-line overrides without rewriting saved configuration", async () => {
  const root = await fixture();
  const path = join(root, "config.toml");
  const original = [
    'host = "127.0.0.1"',
    "port = 8200",
    'dataDir = "saved-data"',
    'browserOrigins = ["https://frontend.example"]',
    'frontend = "saved-web"',
    'soundsDir = "saved-sounds"',
  ].join("\n");
  await writeFile(path, original);
  const options = await parseStandaloneOptions(
    [
      "--host",
      "0.0.0.0",
      "--port",
      "9292",
      "--data-dir",
      "temporary-data",
      "--browser-origin",
      "https://other.example",
      "--frontend",
      "temporary-web",
      "--sounds-dir",
      "temporary-sounds",
    ],
    root,
  );
  expect(options).toEqual({
    hostname: "0.0.0.0",
    port: 9292,
    dataRoot: join(root, "temporary-data"),
    frontend: join(root, "temporary-web"),
    soundsDirectory: join(root, "temporary-sounds"),
    browserOrigins: ["https://other.example"],
  });
  expect(await readFile(path, "utf8")).toBe(original);
  expect((await parseStandaloneOptions([], root)).port).toBe(8200);
});

it("creates defaults rather than saving first-run command-line overrides", async () => {
  const root = await fixture();
  const options = await parseStandaloneOptions(["--host", "127.0.0.1", "--port", "9292"], root);
  expect(options.hostname).toBe("127.0.0.1");
  expect(options.port).toBe(9292);
  const config = Bun.TOML.parse(await readFile(join(root, "config.toml"), "utf8"));
  expect(config).toMatchObject({ host: "0.0.0.0", port: 9191 });
});

it("keeps explicit absolute resource and data paths", async () => {
  const root = await fixture();
  const data = join(root, "external", "data");
  const web = join(root, "external", "web");
  const sounds = join(root, "external", "sounds");
  const options = await parseStandaloneOptions(
    ["--data-dir", data, "--frontend", web, "--sounds-dir", sounds],
    root,
  );
  expect(options).toMatchObject({ dataRoot: data, frontend: web, soundsDirectory: sounds });
});

it.each([
  ['host = ""', /host/i],
  ['port = "9191"', /port/i],
  ["port = 65536", /port/i],
  ['dataDir = ""', /dataDir/i],
  ['browserOrigins = ["*"]', /origin/i],
  ['frontend = ""', /frontend/i],
  ['soundsDir = ""', /soundsDir/i],
  ["unknown = 1", /unknown/i],
  ["not valid TOML =", /config\.toml/i],
])("rejects invalid config even when CLI options override it: %s", async (contents, error) => {
  const root = await fixture();
  await writeFile(join(root, "config.toml"), contents);
  await rejects(
    parseStandaloneOptions(
      [
        "--host",
        "127.0.0.1",
        "--port",
        "9292",
        "--data-dir",
        join(root, "data"),
        "--browser-origin",
        "https://valid.example",
        "--frontend",
        join(root, "web"),
        "--sounds-dir",
        join(root, "sounds"),
      ],
      root,
    ),
    error,
  );
});

it("refuses startup when the adjacent config cannot be created", async () => {
  const root = await fixture();
  const notDirectory = join(root, "not-a-directory");
  await writeFile(notDirectory, "file");
  await rejects(
    parseStandaloneOptions(["--data-dir", join(root, "writable")], notDirectory),
    /config\.toml/i,
  );
});

it("reports an unreadable config instead of replacing it", async () => {
  const root = await fixture();
  await mkdir(join(root, "config.toml"));
  await rejects(parseStandaloneOptions([], root), /config\.toml/i);
});

it.skipIf(process.platform !== "win32")(
  "rejects drive-relative config paths even if a CLI path overrides them",
  async () => {
    const root = await fixture();
    await writeFile(join(root, "config.toml"), 'dataDir = "C:relative"');
    await rejects(
      parseStandaloneOptions(["--data-dir", join(root, "data")], root),
      /drive-relative/i,
    );
  },
);

it.each([
  ["--port", "0"],
  ["--port", "65536"],
  ["--port", "123junk"],
  ["--browser-origin", "https://example.test/path"],
  ["--browser-origin", "https://example.test/.."],
  ["--browser-origin", "*"],
  ["--unknown", "x"],
])("rejects invalid CLI option %s %s", async (flag, value) => {
  const root = await fixture();
  await rejects(parseStandaloneOptions([flag, value], root));
});
