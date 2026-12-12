import { parseVersion } from "./notes";

function replaceVersion(text: string, expected: string, next: string, label: string) {
  const matches = [...text.matchAll(/^(\s*version\s*=\s*")([^"]+)(".*)$/gm)];
  const match = matches[0];
  if (matches.length !== 1 || !match || match[2] !== expected) {
    throw new Error(`Cannot update ${label}: expected exactly one version ${expected}.`);
  }
  return (
    text.slice(0, match.index) +
    match[1] +
    next +
    match[3] +
    text.slice(match.index + match[0].length)
  );
}

export function prepareVersionFiles(
  manifest: string,
  lock: string,
  expected: string,
  next: string,
) {
  parseVersion(expected);
  parseVersion(next);

  const packageHeadings = [...manifest.matchAll(/^\[package\]\r?$/gm)];
  if (packageHeadings.length !== 1 || !packageHeadings[0]) {
    throw new Error("Cannot update the manifest: expected exactly one package section.");
  }
  const start = packageHeadings[0].index;
  const tail = manifest.slice(start + packageHeadings[0][0].length);
  const nextSection = /^\[/m.exec(tail);
  const end = nextSection
    ? start + packageHeadings[0][0].length + nextSection.index
    : manifest.length;
  const updatedManifest =
    manifest.slice(0, start) +
    replaceVersion(manifest.slice(start, end), expected, next, "the manifest") +
    manifest.slice(end);

  const packageBlocks = [...lock.matchAll(/^\[\[package\]\]\r?$/gm)];
  const matches = packageBlocks
    .map((heading, index) => {
      const end = packageBlocks[index + 1]?.index ?? lock.length;
      return { start: heading.index, end, text: lock.slice(heading.index, end) };
    })
    .filter((block) => /^name = "goldfinch"\r?$/m.test(block.text));
  const block = matches[0];
  if (matches.length !== 1 || !block) {
    throw new Error("Cannot update Cargo.lock: expected exactly one Goldfinch package.");
  }
  const updatedLock =
    lock.slice(0, block.start) +
    replaceVersion(block.text, expected, next, "Cargo.lock") +
    lock.slice(block.end);

  return { manifest: updatedManifest, lock: updatedLock };
}
