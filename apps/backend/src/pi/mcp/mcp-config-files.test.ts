import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanupFixtures, fixture } from "../test-fixture";
import {
  createMcpConfigFiles,
  McpConfigBusyError,
  McpConfigChangedError,
} from "./mcp-config-files";

afterEach(cleanupFixtures);

it("edits a server without losing unrelated fields or a byte order mark", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "mcp.json");
  await writeFile(
    path,
    '\uFEFF{"other":{"keep":true},"mcpServers":{"local":{"command":"run","unknown":{"keep":true}}}}\n',
  );
  const files = createMcpConfigFiles();
  const snapshot = await files.load({ personal: path });
  await files.save({
    paths: { personal: path },
    revisions: { personal: snapshot.personal.revision },
    scope: "personal",
    changes: [{ path: ["mcpServers", "local", "enabled"], value: false }],
  });
  const text = await readFile(path, "utf8");
  expect(text.startsWith("\uFEFF")).toBe(true);
  expect(JSON.parse(text.slice(1))).toEqual({
    other: { keep: true },
    mcpServers: { local: { command: "run", unknown: { keep: true }, enabled: false } },
  });
});

it("creates a project override without modifying the personal server", async () => {
  const { agentDir, cwd } = await fixture(false);
  const personal = join(agentDir, "mcp.json");
  const project = join(cwd, ".pi", "mcp.json");
  await writeFile(personal, '{"mcpServers":{"server":{"command":"run","args":["x"]}}}');
  const files = createMcpConfigFiles();
  const snapshot = await files.load({ personal, project });
  await files.save({
    paths: { personal, project },
    revisions: { personal: snapshot.personal.revision, project: snapshot.project!.revision },
    scope: "project",
    changes: [{ path: ["mcpServers", "server"], value: { enabled: false } }],
  });
  expect(JSON.parse(await readFile(project, "utf8"))).toEqual({
    mcpServers: { server: { enabled: false } },
  });
  expect(JSON.parse(await readFile(personal, "utf8"))).toEqual({
    mcpServers: { server: { command: "run", args: ["x"] } },
  });
});

it("preserves external changes to either file and rejects stale edits", async () => {
  const { agentDir, cwd } = await fixture(false);
  const personal = join(agentDir, "mcp.json");
  const project = join(cwd, ".pi", "mcp.json");
  await writeFile(personal, '{"mcpServers":{"server":{"command":"run"}}}');
  const files = createMcpConfigFiles();
  const snapshot = await files.load({ personal, project });
  const external = '{"mcpServers":{"server":{"enabled":false}}}';
  await writeFile(project, external);
  await rejects(
    files.save({
      paths: { personal, project },
      revisions: { personal: snapshot.personal.revision, project: snapshot.project!.revision },
      scope: "personal",
      changes: [{ path: ["mcpServers", "server", "enabled"], value: false }],
    }),
    McpConfigChangedError,
  );
  expect(await readFile(project, "utf8")).toBe(external);
  expect(await readFile(personal, "utf8")).toBe('{"mcpServers":{"server":{"command":"run"}}}');
});

it("leaves invalid, duplicate-key and semantically invalid files unchanged", async () => {
  const { agentDir, cwd } = await fixture(false);
  const personal = join(agentDir, "mcp.json");
  const project = join(cwd, ".pi", "mcp.json");
  const files = createMcpConfigFiles();
  const naming = (path: string) => (error: Error) => error.message.startsWith(`${path}: `);
  for (const original of [
    '{"mcpServers":',
    '{"mcpServers":{"server":{"command":"one","command":"two"}}}',
    '{"mcpServers":{"server":{"url":"file:///bad"}}}',
  ]) {
    await writeFile(personal, original);
    await rejects(files.load({ personal }), naming(personal));
    expect(await readFile(personal, "utf8")).toBe(original);
  }
  await writeFile(personal, "{}");
  await writeFile(project, '{"mcpServers":{"server":{"enabled":false}}}');
  await rejects(files.load({ personal, project }), naming(project));
});

it("reports a conflict when an external edit makes a previously valid file invalid", async () => {
  const { agentDir } = await fixture(false);
  const personal = join(agentDir, "mcp.json");
  await writeFile(personal, '{"mcpServers":{"server":{"command":"run"}}}');
  const files = createMcpConfigFiles();
  const snapshot = await files.load({ personal });
  const external = '{"mcpServers":';
  await writeFile(personal, external);
  await rejects(
    files.save({
      paths: { personal },
      revisions: { personal: snapshot.personal.revision },
      scope: "personal",
      changes: [{ path: ["mcpServers", "server", "enabled"], value: false }],
    }),
    McpConfigChangedError,
  );
  expect(await readFile(personal, "utf8")).toBe(external);
});

it("rejects edits that would leave invalid configuration", async () => {
  const { agentDir } = await fixture(false);
  const personal = join(agentDir, "mcp.json");
  const original = '{"mcpServers":{"server":{"command":"run"}}}';
  await writeFile(personal, original);
  const files = createMcpConfigFiles();
  const snapshot = await files.load({ personal });
  await rejects(
    files.save({
      paths: { personal },
      revisions: { personal: snapshot.personal.revision },
      scope: "personal",
      changes: [{ path: ["mcpServers", "server", "exposure"], value: "invalid" }],
    }),
    { message: /invalid exposure/ },
  );
  expect(await readFile(personal, "utf8")).toBe(original);
});

it("rejects concurrent edits instead of overwriting one of them", async () => {
  const { agentDir } = await fixture(false);
  const personal = join(agentDir, "mcp.json");
  const files = createMcpConfigFiles();
  const snapshot = await files.load({ personal });
  const edit = {
    paths: { personal },
    revisions: { personal: snapshot.personal.revision },
    scope: "personal" as const,
  };
  const first = files.save({
    ...edit,
    changes: [{ path: ["mcpServers", "first"], value: { command: "first" } }],
  });
  const second = files.save({
    ...edit,
    changes: [{ path: ["mcpServers", "second"], value: { command: "second" } }],
  });
  await rejects(second, McpConfigBusyError);
  await first;
  expect(JSON.parse(await readFile(personal, "utf8"))).toEqual({
    mcpServers: { first: { command: "first" } },
  });
});
