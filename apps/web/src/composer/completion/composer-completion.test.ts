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
    text: "one\nSee @src/file.txt  afterwards",
    caret: 22,
  });
  expect(completionAt("person@example.com", 18, 18)).toBeNull();
});

it("quotes paths with spaces and keeps the caret inside directory quotes", () => {
  const text = 'Read @"my fo" next';
  const caret = text.indexOf('" next');
  const context = completionAt(text, caret, caret);
  if (!context) throw new Error("Missing context");
  const result = applyCompletion(text, context, "my folder/", true);
  expect(result.text).toBe('Read @"my folder/" next');
  expect(result.text[result.caret]).toBe('"');
  const unquoted = completionAt("Read @my", 8, 8);
  if (!unquoted) throw new Error("Missing context");
  expect(applyCompletion("Read @my", unquoted, "my file.txt").text).toBe('Read @"my file.txt" ');
});
