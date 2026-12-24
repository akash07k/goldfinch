import { expect, it } from "bun:test";

import { editJsonDocument } from "./json-document";

it("keeps a same-line comment with its entry when adding another", () => {
  for (const eol of ["\n", "\r\n"]) {
    const lines = (...values: string[]) => values.join(eol);
    expect(
      editJsonDocument(lines("{", '  "a": {', '    "x": 1 // about x', "  }", "}"), [
        { path: ["a", "y"], value: 2 },
      ]),
    ).toBe(lines("{", '  "a": {', '    "x": 1, // about x', '    "y": 2', "  }", "}"));
    expect(
      editJsonDocument(lines("{", '  "a": [', "    1, /* one */", "  ]", "}"), [
        { path: ["a", -1], value: 2 },
      ]),
    ).toContain(lines("1, /* one */", "    2"));
  }
});
