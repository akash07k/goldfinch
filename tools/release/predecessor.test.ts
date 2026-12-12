import { expect, it } from "bun:test";
import { selectPredecessor } from "./predecessor";

function release(version: string, prerelease = false) {
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease,
    assets: [
      { name: `Goldfinch-${version.split("+")[0]}-full.nupkg` },
      { name: "releases.win.json" },
    ],
  };
}

it("selects the newest eligible published predecessor across release pages", () => {
  const pages = [
    [release("0.3.0-beta.1", true), { ...release("0.4.0"), draft: true }],
    [release("0.1.0"), release("0.2.0"), { ...release("1.0.0"), tag_name: "other" }],
  ];
  expect(selectPredecessor(pages, "0.3.0")).toEqual({
    tag: "v0.2.0",
    version: "0.2.0",
    package: "Goldfinch-0.2.0-full.nupkg",
  });
  expect(selectPredecessor(pages, "0.3.0-beta.2")?.version).toBe("0.3.0-beta.1");
  expect(selectPredecessor([[]], "0.1.0")).toBeUndefined();
  expect(selectPredecessor([[release("0.1.0+build.1")]], "0.2.0")?.package).toBe(
    "Goldfinch-0.1.0-full.nupkg",
  );
});

it("does not treat a missing package or inconsistent release flag as a first release", () => {
  const missing = { ...release("0.2.0"), assets: [{ name: "releases.win.json" }] };
  expect(() => selectPredecessor([[release("0.1.0"), missing]], "0.3.0")).toThrow(
    "missing the full package",
  );
  expect(() => selectPredecessor([[release("0.2.0", true)]], "0.3.0")).toThrow("prerelease flag");
  expect(() =>
    selectPredecessor(
      [[{ ...release("0.2.0"), assets: [{ name: "Goldfinch-0.2.0-full.nupkg" }] }]],
      "0.3.0",
    ),
  ).toThrow("missing its Velopack feed");
  expect(() => selectPredecessor([[{ ...release("0.2.0"), assets: [{}] }]], "0.3.0")).toThrow(
    "Invalid assets",
  );
  expect(() => selectPredecessor([{}], "0.3.0")).toThrow("Invalid GitHub releases response");
});
