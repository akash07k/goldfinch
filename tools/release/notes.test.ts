import { describe, expect, it } from "bun:test";
import {
  appendDraftNotes,
  parseVersion,
  prepareChangelog,
  releaseNotes,
  suggestVersion,
} from "./notes";

const changelog = `# Changelog

## Unreleased

- New feature.

## 0.1.0

- Initial release.
`;

describe("release versions", () => {
  it("accepts canonical stable and prerelease versions", () => {
    expect(parseVersion("0.2.0")).toEqual({
      major: 0,
      minor: 2,
      patch: 0,
      prerelease: undefined,
    });
    expect(parseVersion("0.2.0-beta.1+build.2").prerelease).toBe("beta.1");
    for (const value of ["v0.2.0", "01.2.3", "1.2.3-rc.01", "1.2.3-rc..1", "1.2"]) {
      expect(() => parseVersion(value)).toThrow("Invalid semantic version");
    }
  });

  it("suggests the highest conventional change including breaking footers", () => {
    expect(suggestVersion("0.1.0", ["chore: clean up"])).toBe("0.1.1");
    expect(suggestVersion("0.1.0", ["fix: repair", "feat(ui): add action"])).toBe("0.2.0");
    expect(suggestVersion("0.2.4", ["fix!: change interface"])).toBe("0.3.0");
    expect(suggestVersion("1.2.4", ["refactor: revise\n\nBREAKING CHANGE: new API"])).toBe("2.0.0");
  });
});

describe("release notes", () => {
  it("appends drafts without changing existing notes or Windows line endings", () => {
    const windows = changelog.replaceAll("\n", "\r\n");
    const result = appendDraftNotes(windows, "### Fixes\n\n- fix: repair");
    expect(result.hasNotes).toBe(true);
    expect(result.changelog).toBe(
      windows.replace(
        "- New feature.\r\n\r\n## 0.1.0",
        "- New feature.\r\n\r\n### Fixes\r\n\r\n- fix: repair\r\n\r\n## 0.1.0",
      ),
    );
    expect(() => appendDraftNotes("# Changelog\n", "- fix: repair")).toThrow("missing");
    expect(() => appendDraftNotes("## Unreleased\n\n## Unreleased\n", "- fix: repair")).toThrow(
      "Duplicate",
    );
  });

  it("merges the initial release without duplicating its section", () => {
    const result = prepareChangelog(changelog, "0.1.0", true);
    expect(result.notes).toBe("- New feature.\n\n- Initial release.");
    expect(result.changelog).toBe(`# Changelog

## Unreleased

## 0.1.0

- New feature.

- Initial release.

`);
  });

  it("creates a stable section and keeps prerelease notes cumulative", () => {
    const preview = prepareChangelog(changelog, "0.2.0-beta.1", false);
    expect(preview.changelog).toBe(changelog);
    expect(preview.notes).toBe("- New feature.");
    const stable = prepareChangelog(changelog, "0.2.0", false);
    expect(stable.changelog).toContain("## Unreleased\n\n## 0.2.0\n\n- New feature.\n\n## 0.1.0");
    expect(stable.notes).toBe(preview.notes);
  });

  it("preserves Windows line endings and rejects ambiguous sections", () => {
    const windows = changelog.replaceAll("\n", "\r\n");
    expect(prepareChangelog(windows, "0.2.0", false).changelog).toBe(
      prepareChangelog(changelog, "0.2.0", false).changelog.replaceAll("\n", "\r\n"),
    );
    expect(() => prepareChangelog(changelog, "0.1.0", false)).toThrow("already contains");
    expect(() => prepareChangelog("## Unreleased\n\n## Unreleased\n", "0.2.0", false)).toThrow(
      "Duplicate",
    );
    expect(() => prepareChangelog("# Changelog\n", "0.2.0", false)).toThrow("missing");
  });

  it("selects notes from the tagged stable release or cumulative prerelease section", () => {
    expect(releaseNotes(changelog, "0.1.0")).toBe("- Initial release.");
    expect(releaseNotes(changelog, "0.2.0-beta.1")).toBe("- New feature.");
    expect(() => releaseNotes(changelog, "0.2.0")).toThrow("missing");
    expect(releaseNotes(changelog, "0.2.0", true)).toBe("- New feature.");
    expect(releaseNotes(changelog, "0.1.0", true)).toBe("- Initial release.");
    expect(() => releaseNotes("# Changelog\n", "0.2.0-beta.1")).toThrow("missing");
  });
});
