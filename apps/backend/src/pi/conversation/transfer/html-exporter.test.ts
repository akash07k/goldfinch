import { afterEach, expect, it } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exportHtmlFile } from "./html-exporter";
import { cleanupFixtures, fixture } from "../../test-fixture";

afterEach(cleanupFixtures);

it("renders Pi JSONL using the installed Pi HTML exporter", async () => {
  const { root, cwd } = await fixture();
  const input = join(root, "session.jsonl");
  const output = join(root, "session.html");
  const timestamp = new Date().toISOString();
  await writeFile(
    input,
    [
      JSON.stringify({ type: "session", version: 3, id: "fixture", timestamp, cwd }),
      JSON.stringify({
        type: "message",
        id: "first",
        parentId: null,
        timestamp,
        message: { role: "user", content: "Branch-only fixture", timestamp: Date.now() },
      }),
    ].join("\n") + "\n",
  );
  await exportHtmlFile(input, output);
  const html = await readFile(output, "utf8");
  const encoded = html.match(
    /<script id="session-data" type="application\/json">([^<]+)<\/script>/,
  )?.[1];
  expect(encoded).toBeDefined();
  expect(Buffer.from(encoded!, "base64").toString("utf8")).toContain("Branch-only fixture");
  expect(html).toContain("$${totalCost.toFixed(3)}");
});
