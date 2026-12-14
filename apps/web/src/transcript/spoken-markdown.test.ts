// @vitest-environment happy-dom
import { expect, it } from "vite-plus/test";
import { spokenMarkdown } from "./spoken-markdown";

it("preserves text and structure in nested lists and tables", () => {
  expect(spokenMarkdown("Before &amp; after.\n\n- One\n  - **Two**", false)).toBe(
    "Before & after. List item. One. List item. Two",
  );
  expect(spokenMarkdown("| Name | Value |\n| --- | --- |\n| A | B |", false)).toBe(
    "Name, Value. A, B",
  );
});

it("keeps streaming code intact and hides an unfinished link destination", () => {
  expect(spokenMarkdown("```js\n**still code", true)).toBe("Code block. **still code");
  expect(spokenMarkdown("Read [the guide](https://example.com", true)).toBe("Read Link. the guide");
  expect(spokenMarkdown("Try `value + 1", true)).toBe("Try Inline code. value + 1");
  expect(spokenMarkdown("- Read [the guide](https://example.com", true)).toBe(
    "List item. Read Link. the guide",
  );
});
