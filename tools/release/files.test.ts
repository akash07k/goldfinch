import { expect, it } from "bun:test";
import { prepareVersionFiles } from "./files";

const manifest = `[package]
name = "goldfinch"
version = "0.1.0"

[dependencies]
other = "1"
`;
const lock = `version = 4

[[package]]
name = "goldfinch"
version = "0.1.0"
dependencies = ["other"]

[[package]]
name = "other"
version = "1.0.0"
`;

it("updates only the Goldfinch manifest and lock versions", () => {
  const result = prepareVersionFiles(manifest, lock, "0.1.0", "0.2.0-beta.1");
  expect(result.manifest).toBe(manifest.replace('version = "0.1.0"', 'version = "0.2.0-beta.1"'));
  expect(result.lock).toBe(lock.replace('version = "0.1.0"', 'version = "0.2.0-beta.1"'));
  expect(result.lock).toContain('version = "1.0.0"');
});

it("refuses inconsistent or ambiguous versions instead of rewriting other packages", () => {
  expect(() => prepareVersionFiles(manifest, lock, "0.2.0", "0.3.0")).toThrow("manifest");
  expect(() =>
    prepareVersionFiles(manifest, lock.replace("0.1.0", "0.0.9"), "0.1.0", "0.2.0"),
  ).toThrow("Cargo.lock");
  expect(() => prepareVersionFiles(manifest, lock + lock, "0.1.0", "0.2.0")).toThrow(
    "exactly one Goldfinch",
  );
});
