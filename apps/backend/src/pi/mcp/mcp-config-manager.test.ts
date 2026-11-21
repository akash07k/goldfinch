import { afterEach, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import type { McpConfigRequest } from "contracts";
import { cleanupFixtures, fixture } from "../test-fixture";
import { createMcpConfigManager } from "./mcp-config-manager";
import { McpConfigChangedError } from "./mcp-config-files";

afterEach(cleanupFixtures);

const noSessionTrust = () => undefined;
const selected = () => {};
const personalTarget = { scope: "global" } as const;

it("edits personal servers without a conversation and preserves unrelated fields", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "mcp.json");
  await writeFile(path, '{"extra":true,"mcpServers":{"local":{"command":"run","unknown":42}}}');
  const manager = createMcpConfigManager(agentDir);
  const state = await manager.load(personalTarget, undefined, noSessionTrust, selected);
  await manager.save(
    {
      action: "save",
      target: personalTarget,
      revisions: state.revisions,
      projectTrusted: state.projectTrusted,
      changes: [{ action: "set", server: "local", path: ["enabled"], value: false }],
    },
    undefined,
    noSessionTrust,
    selected,
  );
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
    extra: true,
    mcpServers: { local: { command: "run", unknown: 42, enabled: false } },
  });
});

it("requires explicit project trust and detects revoked trust before saving", async () => {
  const { agentDir, cwd } = await fixture(false);
  const target = { scope: "project", project: { kind: "folder", cwd } } as const;
  const manager = createMcpConfigManager(agentDir);
  const original = await manager.load(target, cwd, noSessionTrust, selected);
  expect(original.projectTrusted).toBe(false);
  expect(original.project).toBeNull();
  const request = {
    action: "save",
    target,
    revisions: original.revisions,
    projectTrusted: false,
    changes: [{ action: "set", server: "local", path: [], value: { command: "run" } }],
  } satisfies Extract<McpConfigRequest, { action: "save" }>;
  await rejects(manager.save(request, cwd, noSessionTrust, selected), /Trust this project/);

  const store = new ProjectTrustStore(agentDir);
  store.set(cwd, true);
  const trusted = await manager.load(target, cwd, noSessionTrust, selected);
  store.set(cwd, false);
  await rejects(
    manager.save(
      { ...request, revisions: trusted.revisions, projectTrusted: trusted.projectTrusted },
      cwd,
      noSessionTrust,
      selected,
    ),
    McpConfigChangedError,
  );
});

it("edits a trusted project override without changing the personal server", async () => {
  const { agentDir, cwd } = await fixture(false);
  const path = join(agentDir, "mcp.json");
  await writeFile(path, '{"mcpServers":{"local":{"command":"run","args":["one"]}}}');
  const target = { scope: "project", project: { kind: "folder", cwd } } as const;
  const manager = createMcpConfigManager(agentDir);
  const state = await manager.load(target, cwd, () => true, selected);
  await manager.save(
    {
      action: "save",
      target,
      revisions: state.revisions,
      projectTrusted: true,
      changes: [{ action: "set", server: "local", path: [], value: { enabled: false } }],
    },
    cwd,
    () => true,
    selected,
  );
  expect(JSON.parse(await readFile(join(cwd, ".pi", "mcp.json"), "utf8"))).toEqual({
    mcpServers: { local: { enabled: false } },
  });
  expect(await readFile(path, "utf8")).toBe(
    '{"mcpServers":{"local":{"command":"run","args":["one"]}}}',
  );
});

it("does not read or overwrite an untrusted project configuration", async () => {
  const { agentDir, cwd } = await fixture(false);
  const project = join(cwd, ".pi", "mcp.json");
  await writeFile(project, "{invalid");
  const manager = createMcpConfigManager(agentDir);
  const target = { scope: "global", project: { kind: "folder", cwd } } as const;
  const state = await manager.load(target, cwd, noSessionTrust, selected);
  expect(state.projectTrusted).toBe(false);
  expect(state.project).toBeNull();
  await manager.save(
    {
      action: "save",
      target,
      revisions: state.revisions,
      projectTrusted: false,
      changes: [{ action: "set", server: "personal", path: [], value: { command: "run" } }],
    },
    cwd,
    noSessionTrust,
    selected,
  );
  expect(await readFile(project, "utf8")).toBe("{invalid");
});

it("rechecks session trust and selection immediately before replacing the file", async () => {
  const { agentDir, cwd } = await fixture(false);
  const target = { scope: "project", project: { kind: "folder", cwd } } as const;
  const manager = createMcpConfigManager(agentDir);
  let sessionTrust = true;
  const state = await manager.load(target, cwd, () => sessionTrust, selected);
  let assertions = 0;
  const request = {
    action: "save",
    target,
    revisions: state.revisions,
    projectTrusted: state.projectTrusted,
    changes: [{ action: "set", server: "local", path: [], value: { command: "run" } }],
  } satisfies Extract<McpConfigRequest, { action: "save" }>;
  await rejects(
    manager.save(
      request,
      cwd,
      () => sessionTrust,
      () => {
        if (++assertions === 2) sessionTrust = false;
      },
    ),
    McpConfigChangedError,
  );
  expect(await Bun.file(join(cwd, ".pi", "mcp.json")).exists()).toBe(false);

  sessionTrust = true;
  assertions = 0;
  await rejects(
    manager.save(
      request,
      cwd,
      () => sessionTrust,
      () => {
        if (++assertions === 2) throw new Error("Selection changed");
      },
    ),
    /Selection changed/,
  );
  expect(await Bun.file(join(cwd, ".pi", "mcp.json")).exists()).toBe(false);
});

it("rejects a stale second client without overwriting the first", async () => {
  const { agentDir } = await fixture(false);
  const manager = createMcpConfigManager(agentDir);
  const state = await manager.load(personalTarget, undefined, noSessionTrust, selected);
  const request = {
    action: "save",
    target: personalTarget,
    revisions: state.revisions,
    projectTrusted: null,
    changes: [{ action: "set", server: "first", path: [], value: { command: "run" } }],
  } satisfies Extract<McpConfigRequest, { action: "save" }>;
  await manager.save(request, undefined, noSessionTrust, selected);
  await rejects(
    manager.save(
      {
        ...request,
        changes: [{ action: "set", server: "second", path: [], value: { command: "run" } }],
      },
      undefined,
      noSessionTrust,
      selected,
    ),
    McpConfigChangedError,
  );
  expect(JSON.parse(await readFile(join(agentDir, "mcp.json"), "utf8"))).toEqual({
    mcpServers: { first: { command: "run" } },
  });
});

it("preserves an external edit made while the replacement is being prepared", async () => {
  const { agentDir } = await fixture(false);
  const path = join(agentDir, "mcp.json");
  await writeFile(path, '{"mcpServers":{"local":{"command":"run"}}}');
  const manager = createMcpConfigManager(agentDir);
  const state = await manager.load(personalTarget, undefined, noSessionTrust, selected);
  const external = '{"mcpServers":{"local":{"command":"external"}}}';
  let assertions = 0;
  await rejects(
    manager.save(
      {
        action: "save",
        target: personalTarget,
        revisions: state.revisions,
        projectTrusted: null,
        changes: [{ action: "set", server: "local", path: ["enabled"], value: false }],
      },
      undefined,
      noSessionTrust,
      () => {
        if (++assertions === 2) writeFileSync(path, external);
      },
    ),
    McpConfigChangedError,
  );
  expect(await readFile(path, "utf8")).toBe(external);
});
