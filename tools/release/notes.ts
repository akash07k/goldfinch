import { parseVersion, versionFromTag } from "../../packages/contracts/src/release/versions";

export { parseVersion, versionFromTag };

export function suggestVersion(baseline: string, commits: string[]) {
  const { major, minor, patch } = parseVersion(baseline);
  let level: "patch" | "minor" | "breaking" = "patch";
  for (const commit of commits) {
    const header = /^(?<type>[a-z][a-z0-9-]*)(?:\([^\r\n)]+\))?(?<breaking>!)?:/i.exec(commit);
    if (header?.groups?.breaking || /^BREAKING[ -]CHANGE:\s/m.test(commit)) {
      level = "breaking";
      break;
    }
    if (header?.groups?.type?.toLowerCase() === "feat") level = "minor";
  }
  const increment = (value: number) => {
    const next = value + 1;
    if (!Number.isSafeInteger(next)) throw new Error("Suggested version component is too large.");
    return next;
  };
  if (level === "breaking" && major > 0) return `${increment(major)}.0.0`;
  if (level !== "patch") return `${major}.${increment(minor)}.0`;
  return `${major}.${minor}.${increment(patch)}`;
}

type Section = { headingEnd: number; bodyEnd: number; body: string };

function sections(text: string) {
  const headings = [...text.matchAll(/^## ([^\r\n]+)(?=\r?$)/gm)];
  const result = new Map<string, Section>();
  for (const [index, heading] of headings.entries()) {
    const name = heading[0].slice(3).trim();
    if (result.has(name)) throw new Error(`Duplicate changelog section: ${name}`);
    const headingEnd = heading.index + heading[0].length;
    const bodyEnd = headings[index + 1]?.index ?? text.length;
    result.set(name, { headingEnd, bodyEnd, body: text.slice(headingEnd, bodyEnd).trim() });
  }
  return result;
}

export function appendDraftNotes(text: string, draft: string) {
  const unreleased = sections(text).get("Unreleased");
  if (!unreleased) throw new Error("The changelog is missing its Unreleased section.");
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const prefix = text.slice(0, unreleased.bodyEnd).replace(/(?:\r?\n)+$/, "");
  const suffix = text.slice(unreleased.bodyEnd);
  return {
    hasNotes: Boolean(unreleased.body),
    changelog:
      prefix +
      newline +
      newline +
      draft.replaceAll("\n", newline) +
      newline +
      (suffix ? newline : "") +
      suffix,
  };
}

/** `allowUnreleased` lets a local package build run before the version has its section. */
export function releaseNotes(text: string, version: string, allowUnreleased = false) {
  const all = sections(text);
  const unreleased = parseVersion(version).prerelease || (allowUnreleased && !all.has(version));
  const section = unreleased ? "Unreleased" : version;
  const found = all.get(section);
  if (!found) throw new Error(`The changelog is missing its ${section} section.`);
  return found.body;
}

export function prepareChangelog(
  text: string,
  version: string,
  allowExisting: boolean,
): { changelog: string; notes: string } {
  const parsed = parseVersion(version);
  const found = sections(text);
  const unreleased = found.get("Unreleased");
  if (!unreleased) throw new Error("The changelog is missing its Unreleased section.");
  if (parsed.prerelease) return { changelog: text, notes: unreleased.body };

  const existing = found.get(version);
  if (existing && !allowExisting) {
    throw new Error(`The changelog already contains version ${version}.`);
  }
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const notes = unreleased.body;
  const remaining =
    text.slice(0, unreleased.headingEnd) + newline + newline + text.slice(unreleased.bodyEnd);
  if (existing) {
    const target = sections(remaining).get(version);
    if (!target) throw new Error(`Cannot find changelog section ${version}.`);
    const merged = [notes, target.body].filter(Boolean).join(newline + newline);
    return {
      changelog:
        remaining.slice(0, target.headingEnd) +
        newline +
        newline +
        merged +
        newline +
        newline +
        remaining.slice(target.bodyEnd),
      notes: merged,
    };
  }
  const section = `## ${version}${newline}${newline}${notes}${newline}${newline}`;
  const insertAt = unreleased.headingEnd + newline.length * 2;
  return {
    changelog: remaining.slice(0, insertAt) + section + remaining.slice(insertAt),
    notes,
  };
}
