import { afterEach, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ModelRuntime, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { createProviderDefaults } from "../defaults/provider-defaults";
import { startPiSession } from "../../../sessions/session";
import { cleanupFixtures, fixture } from "../../../test-fixture";

afterEach(cleanupFixtures);

it("preserves Pi resource paths and inclusion and exclusion rules across scopes", async () => {
  const { root, cwd, agentDir, manager } = await fixture();
  const marker = (name: string) => join(root, `${name}.marker`);
  const extension = (name: string) =>
    `import { writeFileSync } from "node:fs";
     export default (pi) => pi.on("session_start", () => writeFileSync(${JSON.stringify(marker(name))}, "loaded"));`;
  await mkdir(join(agentDir, "custom"), { recursive: true });
  await mkdir(join(cwd, ".pi", "custom"), { recursive: true });
  await writeFile(join(agentDir, "custom", "global.js"), extension("global"));
  await writeFile(join(agentDir, "extensions", "included.js"), extension("included"));
  await writeFile(join(agentDir, "extensions", "excluded.js"), extension("excluded"));
  await writeFile(join(cwd, ".pi", "custom", "project.js"), extension("project"));
  new ProjectTrustStore(agentDir).set(cwd, true);
  const settings = createProviderDefaults(
    await ModelRuntime.create({ allowModelNetwork: false }),
    agentDir,
  ).settings;
  for (const { target, paths, projectCwd } of [
    {
      target: { scope: "global" as const },
      paths: ["custom/global.js", "!extensions/*.js", "+extensions/included.js"],
      projectCwd: undefined,
    },
    {
      target: { scope: "project" as const, project: { kind: "folder" as const, cwd } },
      paths: ["custom/project.js"],
      projectCwd: cwd,
    },
  ]) {
    const load = { action: "load" as const, target, field: "extensions" as const };
    const state = await settings.load(load, projectCwd);
    await settings.save(
      {
        ...load,
        action: "save",
        revisions: state.revisions,
        projectTrust: state.projectTrust,
        value: paths,
      },
      projectCwd,
      () => {},
    );
  }
  const result = await startPiSession({
    sessionManager: manager,
    askProjectTrust: async () => true,
    bindings: {
      onError: ({ error }) => {
        throw new Error(error);
      },
    },
  });
  if (!result) throw new Error("Session was unexpectedly canceled");
  try {
    expect(existsSync(marker("global"))).toBe(true);
    expect(existsSync(marker("project"))).toBe(true);
    expect(existsSync(marker("included"))).toBe(true);
    expect(existsSync(marker("excluded"))).toBe(false);
  } finally {
    result.session.dispose();
  }
});
