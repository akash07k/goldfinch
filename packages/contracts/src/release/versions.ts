type Version = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string | undefined;
};

export function parseVersion(value: string): Version {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(
      value,
    );
  const identifiers = (part: string | undefined, prerelease: boolean) =>
    !part ||
    part
      .split(".")
      .every(
        (item) =>
          item.length > 0 &&
          (!prerelease || !/^\d+$/.test(item) || item === "0" || !item.startsWith("0")),
      );
  if (!match || !identifiers(match[4], true) || !identifiers(match[5], false)) {
    throw new Error(`Invalid semantic version: ${value}`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger)) {
    throw new Error(`Semantic version components are too large: ${value}`);
  }
  return { major, minor, patch, prerelease: match[4] };
}

export function versionFromTag(tag: string) {
  if (!tag.startsWith("v")) return undefined;
  const version = tag.slice(1);
  try {
    parseVersion(version);
    return version;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.startsWith("Invalid semantic version:") ||
        error.message.startsWith("Semantic version components are too large:"))
    ) {
      return undefined;
    }
    throw error;
  }
}
