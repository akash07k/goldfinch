import { expect, it } from "vite-plus/test";
import { applyCompletion, completionAt, matchesCommand } from "./composer-completion";

it("finds slash commands and extension arguments at the caret", () => {
  expect(completionAt("  /ski suffix", 6, 6)).toEqual({
    kind: "command",
    start: 2,
    end: 6,
    prefix: "ski",
  });
  expect(completionAt("/fixture one\ntwo suffix", 16, 16)).toEqual({
    kind: "arguments",
    start: 9,
    end: 16,
    command: "fixture",
    prefix: "one\ntwo",
  });
  expect(completionAt("text /tree", 10, 10)).toBeNull();
  expect(completionAt("/tree", 1, 4)).toBeNull();
  expect(matchesCommand("skill:fixture", "fxt")).toBe(true);
  expect(matchesCommand("tree", "xyz")).toBe(false);
});

it("replaces only the matched token and retains multiline surroundings", () => {
  const text = "one\nSee @src/fi afterwards";
  const caret = text.indexOf(" afterwards");
  const context = completionAt(text, caret, caret);
  expect(context).toEqual({ kind: "path", start: 8, end: caret, prefix: "src/fi", quoted: false });
  if (!context) throw new Error("Missing context");
  expect(applyCompletion(text, context, "src/file.txt")).toEqual({
    text: "one\nSee src/file.txt  afterwards",
    caret: 21,
  });
  expect(completionAt("person@example.com", 18, 18)).toBeNull();
});

it("quotes paths with spaces and keeps the caret inside directory quotes", () => {
  const text = 'Read @"my fo" next';
  const caret = text.indexOf('" next');
  const context = completionAt(text, caret, caret);
  if (!context) throw new Error("Missing context");
  const result = applyCompletion(text, context, "my folder/", true);
  expect(result.text).toBe('Read "my folder/" next');
  expect(result.text[result.caret]).toBe('"');
  const unquoted = completionAt("Read @my", 8, 8);
  if (!unquoted) throw new Error("Missing context");
  expect(applyCompletion("Read @my", unquoted, "my file.txt").text).toBe('Read "my file.txt" ');
});

it("keeps completing inside an accepted directory until the path changes", () => {
  const context = completionAt("@sr", 3, 3);
  if (!context) throw new Error("Missing context");
  const { text, caret, trigger } = applyCompletion("@sr", context, "src/", true);
  expect(text).toBe("src/");
  expect(completionAt(`${text}ma`, caret + 2, caret + 2, trigger)).toEqual({
    kind: "path",
    start: 0,
    end: 6,
    prefix: "src/ma",
    quoted: false,
  });
  expect(completionAt("src/ x", 6, 6, trigger)).toBeNull();
  expect(completionAt("sr", 2, 2, trigger)).toBeNull();
});

it("keeps inserted paths from reading as commands", () => {
  const context = completionAt("@", 1, 1);
  if (!context) throw new Error("Missing context");
  expect(applyCompletion("@", context, "!date").text).toBe("./!date ");
  expect(applyCompletion("@", context, "/export").text).toBe('"/export" ');
});
