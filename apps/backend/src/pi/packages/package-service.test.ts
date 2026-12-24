import { afterEach, expect, it } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { NotificationDraft } from "contracts";
import { cleanupFixtures, fixture } from "../test-fixture";
import { createPackageContext } from "./package-context";
import { createPackageService as createUntrackedService } from "./package-service";
import { waitFor, within } from "../../test-support/wait";

const services: ReturnType<typeof createUntrackedService>[] = [];
const releases: Array<() => void> = [];
afterEach(async () => {
  // Release blocked operations first; close waits for them.
  for (const release of releases.splice(0)) release();
  await Promise.all(services.splice(0).map((service) => service.close()));
  await cleanupFixtures();
});
const target = { scope: "global" } as const;
const selected = () => {};
const noTrust = () => undefined;

// Registers the service so it is closed even when an assertion fails.
function createPackageService(...args: Parameters<typeof createUntrackedService>) {
  const service = createUntrackedService(...args);
  services.push(service);
  return service;
}

function settled(service: ReturnType<typeof createPackageService>) {
  return waitFor(() => {
    const state = service.snapshot();
    return state && state.status !== "running" ? state : undefined;
  }, "the package operation to settle");
}

it("adds and removes a local package while preserving other resource selections", async () => {
  const { agentDir, cwd } = await fixture(false);
  const original = { source: "./keep", skills: ["one"], autoload: false };
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [original] }));
  const path = join(cwd, "package");
  await mkdir(path);
  const entries: NotificationDraft[] = [];
  const service = createPackageService(agentDir, (entry) => entries.push(entry));
  const initial = await service.inspect(target, cwd);
  service.start(
    { action: "install", target, revision: initial.revision, source: "package" },
    cwd,
    noTrust,
    selected,
  );
  expect((await settled(service)).status).toBe("complete");
  const installed = await service.inspect(target, cwd);
  expect(installed.packages).toHaveLength(2);
  expect(JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")).packages[0]).toEqual(
    original,
  );
  service.start(
    {
      action: "remove",
      target,
      revision: installed.revision,
      source: installed.packages[1]!.source,
    },
    cwd,
    noTrust,
    selected,
  );
  expect((await settled(service)).status).toBe("complete");
  expect(JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")).packages).toEqual([
    original,
  ]);
  expect(entries.map((entry) => entry.kind)).toEqual(["completion", "completion"]);
  await service.close();
});

it("rejects stale declarations and untrusted project changes", async () => {
  const { agentDir, cwd } = await fixture(false);
  const service = createPackageService(agentDir, () => {});
  const initial = await service.inspect(target, cwd);
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["./other"] }));
  service.start({ action: "update", target, revision: initial.revision }, cwd, noTrust, selected);
  expect((await settled(service)).message).toContain("declarations or project trust changed");
  const project = { scope: "project", project: { kind: "folder", cwd } } as const;
  const state = await service.inspect(project, cwd);
  service.start(
    { action: "install", target: project, revision: state.revision, source: cwd },
    cwd,
    noTrust,
    selected,
  );
  expect((await settled(service)).message).toContain("Trust this project");
  await service.close();
});

it("rejects an update if project trust changes while the context opens", async () => {
  const { agentDir, cwd } = await fixture(false);
  let trusted = true;
  let revoke = false;
  let invoked = false;
  const open: typeof createPackageContext = async (...args) => {
    const context = await createPackageContext(...args);
    if (revoke) trusted = false;
    context.manager.update = async () => {
      invoked = true;
    };
    return context;
  };
  const service = createPackageService(agentDir, () => {}, open);
  const state = await service.inspect(target, cwd, true);
  revoke = true;
  service.start(
    { action: "update", target, revision: state.revision },
    cwd,
    () => trusted,
    selected,
  );
  expect((await settled(service)).message).toContain("Project trust changed");
  expect(invoked).toBe(false);
  await service.close();
});

it("reports an offline update without claiming a package changed", async () => {
  const { agentDir } = await fixture(false);
  const entries: NotificationDraft[] = [];
  const service = createPackageService(agentDir, (entry) => entries.push(entry));
  const state = await service.inspect(target);
  expect(state.offline).toBe(true);
  service.start(
    { action: "update", target, revision: state.revision },
    undefined,
    noTrust,
    selected,
  );
  expect((await settled(service)).message).toBe("Pi is offline. No packages were updated.");
  expect(entries).toMatchObject([
    { kind: "info", message: "Pi is offline. No packages were updated." },
  ]);
  await service.close();
});

it("does not invoke Pi for a network package install while offline", async () => {
  const { agentDir } = await fixture(false);
  let invoked = false;
  const open: typeof createPackageContext = async (...args) => {
    const context = await createPackageContext(...args);
    context.manager.install = async () => {
      invoked = true;
    };
    return context;
  };
  const service = createPackageService(agentDir, () => {}, open);
  const state = await service.inspect(target);
  service.start(
    { action: "install", target, revision: state.revision, source: "npm:example" },
    undefined,
    noTrust,
    selected,
  );
  expect((await settled(service)).message).toContain("Pi is offline");
  expect(invoked).toBe(false);
  await service.close();
});

it("reports an install failure without changing the configured packages", async () => {
  const { agentDir, cwd } = await fixture(false);
  const entries: NotificationDraft[] = [];
  const service = createPackageService(agentDir, (entry) => entries.push(entry));
  const state = await service.inspect(target, cwd);
  service.start(
    { action: "install", target, revision: state.revision, source: "./missing" },
    cwd,
    noTrust,
    selected,
  );
  const result = await settled(service);
  expect(result.status).toBe("failed");
  expect(result.message).toContain("Path does not exist");
  expect(result.message).not.toContain("Package files may have changed");
  expect((await service.inspect(target, cwd)).packages).toEqual([]);
  expect(entries).toMatchObject([{ kind: "error" }]);
  await service.close();
});

it("allows Pi to remove configured network packages while offline", async () => {
  const { agentDir } = await fixture(false);
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ packages: ["git:example/repo"] }),
  );
  let removed = false;
  const open: typeof createPackageContext = async (...args) => {
    const context = await createPackageContext(...args);
    context.manager.remove = async () => {
      removed = true;
    };
    return context;
  };
  const service = createPackageService(agentDir, () => {}, open);
  const state = await service.inspect(target);
  service.start(
    { action: "remove", target, revision: state.revision, source: "git:example/repo" },
    undefined,
    noTrust,
    selected,
  );
  expect((await settled(service)).status).toBe("complete");
  expect(removed).toBe(true);
  expect(JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")).packages).toEqual([]);
  await service.close();
});

it("blocks subsequent operations when an update fails before another update settles", async () => {
  const { agentDir } = await fixture(false);
  process.env.PI_OFFLINE = "0";
  let release!: () => void;
  let remainingFinished = false;
  const remaining = new Promise<void>((resolve) => (release = resolve)).then(() => {
    remainingFinished = true;
  });
  releases.push(release);
  const open: typeof createPackageContext = async (...args) => {
    const context = await createPackageContext(...args);
    context.manager.update = async () => {
      await Promise.all([Promise.reject(new Error("Fixture update failed")), remaining]);
    };
    return context;
  };
  const entries: NotificationDraft[] = [];
  const service = createPackageService(agentDir, (entry) => entries.push(entry), open);
  const state = await service.inspect(target);
  const action = { action: "update", target, revision: state.revision } as const;
  service.start(action, undefined, noTrust, selected);
  const result = await settled(service);
  expect(result.status).toBe("uncertain");
  expect(result.message).toContain("Other updates may still be running");
  expect(remainingFinished).toBe(false);
  expect(() => service.start(action, undefined, noTrust, selected)).toThrow(
    "previous update may still be running",
  );
  expect(entries).toMatchObject([{ kind: "error" }]);
  release();
  await remaining;
  expect(() => service.start(action, undefined, noTrust, selected)).toThrow(
    "previous update may still be running",
  );
  await service.close();
});

it("does not start a second operation or save stale declarations after an interrupted install", async () => {
  const { agentDir, cwd } = await fixture(false);
  process.env.PI_OFFLINE = "0";
  const path = join(cwd, "package");
  await mkdir(path);
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => (started = resolve));
  const blocker = new Promise<void>((resolve) => (release = resolve));
  releases.push(release);
  const open: typeof createPackageContext = async (...args) => {
    const context = await createPackageContext(...args);
    context.manager.install = async () => {
      started();
      await blocker;
    };
    return context;
  };
  const service = createPackageService(agentDir, () => {}, open);
  const state = await service.inspect(target, cwd);
  const action = { action: "install", target, revision: state.revision, source: path } as const;
  service.start(action, cwd, noTrust, selected);
  await within(entered, "the install to start");
  expect(() => service.start(action, cwd, noTrust, selected)).toThrow("already running");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: ["./external"] }));
  release();
  expect((await settled(service)).message).toContain("declarations changed before saving");
  expect(JSON.parse(await readFile(join(agentDir, "settings.json"), "utf8")).packages).toEqual([
    "./external",
  ]);
  await service.close();
});
