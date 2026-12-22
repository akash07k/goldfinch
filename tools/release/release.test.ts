import { afterEach, expect, it, setDefaultTimeout } from "bun:test";
import { rejects } from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareRelease, pushLocalRelease, resumeLocalRelease } from "./release";
import { releaseGitEnvironment } from "./git-environment";
import {
  acceptRelease,
  addFeature,
  addRouting,
  cleanupFixtures,
  fixture,
  git,
  release,
  route,
  routed,
  trackFixtureWork,
  trackIsolatedFixtureWork,
} from "./release.fixture";

setDefaultTimeout(30_000);

afterEach(cleanupFixtures, 30_000);

it("isolates release Git commands from inherited repository routing", () => {
  const environment = releaseGitEnvironment({
    PATH: "fixture-path",
    GIT_DIR: "other.git",
    GIT_WORK_TREE: "other-worktree",
    GIT_INDEX_FILE: "other-index",
    GIT_COMMON_DIR: "other-common",
    GIT_ALTERNATE_OBJECT_DIRECTORIES: "other-alternate-objects",
    GIT_OBJECT_DIRECTORY: "other-objects",
    GIT_NAMESPACE: "other-namespace",
    GIT_DISCOVERY_ACROSS_FILESYSTEM: "1",
    GIT_REPLACE_REF_BASE: "refs/replace/fixture",
    GIT_SHALLOW_FILE: "other-shallow",
    GIT_CEILING_DIRECTORIES: "other-ceiling",
    GIT_QUARANTINE_PATH: "other-quarantine",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "core.worktree",
    GIT_CONFIG_VALUE_0: "other-worktree",
    GIT_CONFIG_GLOBAL: "fixture-config",
  });
  expect(environment).toEqual({
    PATH: "fixture-path",
  });
});

it("prepares the first release while preserving unrelated staged changes and declining a push", async () => {
  const { root, remote } = await fixture();
  await writeFile(join(root, "unrelated.txt"), "staged change\n");
  git(root, "add", "unrelated.txt");
  const { prompts, reports } = await release(root, ["", "n"]);
  expect(prompts[0]).toContain("[0.1.0]");
  expect(git(root, "tag", "--list")).toBe("v0.1.0");
  expect(git(root, "for-each-ref", "--format=%(contents:subject)", "refs/tags/v0.1.0")).toBe(
    "Release v0.1.0",
  );
  expect(git(root, "diff", "--cached", "--name-only")).toBe("unrelated.txt");
  expect(git(root, "show", "--format=", "--name-only", "HEAD")).not.toContain("unrelated.txt");
  const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");
  expect(changelog.match(/## 0\.1\.0/g)).toHaveLength(1);
  expect(changelog).toContain("- New feature.\n\n- Initial release.");
  expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("");
  expect(reports.join("\n")).toContain("Inspect the commit and tag before pushing");
});

it("uses conventional commits to suggest and prepare a later stable release", async () => {
  const { root } = await fixture();
  await release(root, ["", "n"]);
  await addFeature(root);
  const { prompts } = await release(root, ["", "n"]);
  expect(prompts[0]).toContain("[0.2.0]");
  expect(git(root, "tag", "--list", "v0.2.0")).toBe("v0.2.0");
  const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");
  expect(changelog).toContain("## 0.2.0\n\n- Another feature.");
  expect(await readFile(join(root, "Cargo.lock"), "utf8")).toContain('version = "0.2.0"');
});

it.each(["0.2.0", "0.2.0-beta.1"])(
  "refuses %s without release notes before changing files, commits, or tags",
  async (version) => {
    const { root } = await fixture();
    const paths = [
      "CHANGELOG.md",
      "Cargo.lock",
      join("apps", "desktop", "src-tauri", "Cargo.toml"),
    ];
    await writeFile(
      join(root, "CHANGELOG.md"),
      "# Changelog\n\n## Unreleased\n\n \t\n## 0.1.0\n\n- Initial release.\n",
    );
    git(root, "add", "CHANGELOG.md");
    git(root, "commit", "-m", "chore: clear unreleased notes");
    const before = await Promise.all(paths.map((path) => readFile(join(root, path), "utf8")));
    const head = git(root, "rev-parse", "HEAD");
    const reports: string[] = [];

    await rejects(
      prepareRelease(
        root,
        async () => version,
        (message) => reports.push(message),
      ),
      /release notes/i,
    );

    expect(await Promise.all(paths.map((path) => readFile(join(root, path), "utf8")))).toEqual(
      before,
    );
    expect(git(root, "rev-parse", "HEAD")).toBe(head);
    expect(git(root, "tag", "--list")).toBe("");
    expect(git(root, "status", "--porcelain")).toBe("");
    expect(reports).toEqual([]);
  },
);

it("uses the existing initial version notes when Unreleased is empty", async () => {
  const { root } = await fixture();
  await writeFile(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## Unreleased\n\n## 0.1.0\n\n- Initial release.\n",
  );
  git(root, "add", "CHANGELOG.md");
  git(root, "commit", "-m", "chore: retain initial release notes");

  const { reports } = await release(root, ["", "n"]);

  expect(git(root, "tag", "--list")).toBe("v0.1.0");
  expect(reports.join("\n")).toContain("- Initial release.");
});

it("creates an empty first release commit when version and notes already match", async () => {
  const { root } = await fixture();
  const changelog = "# Changelog\n\n## Unreleased\n\n## 0.1.0\n\n- Initial release.\n\n";
  await writeFile(join(root, "CHANGELOG.md"), changelog);
  git(root, "add", "CHANGELOG.md");
  git(root, "commit", "-m", "chore: retain initial release notes");
  const previous = git(root, "rev-parse", "HEAD");
  await writeFile(join(root, "unrelated.txt"), "staged change\n");
  git(root, "add", "unrelated.txt");

  const { reports } = await release(root, ["", "n"]);

  expect(git(root, "log", "-1", "--format=%s")).toBe("chore(release): v0.1.0");
  expect(git(root, "rev-parse", "HEAD^")).toBe(previous);
  expect(git(root, "rev-parse", "HEAD^{tree}")).toBe(git(root, "rev-parse", `${previous}^{tree}`));
  expect(git(root, "rev-parse", "v0.1.0^{commit}")).toBe(git(root, "rev-parse", "HEAD"));
  expect(git(root, "diff", "--cached", "--name-only")).toBe("unrelated.txt");
  expect(await readFile(join(root, "CHANGELOG.md"), "utf8")).toBe(changelog);
  expect(reports.join("\n")).toContain("- Initial release.");
});

it("prepares and resumes an unchanged first release for local publication", async () => {
  const { root, remote } = await fixture();
  await writeFile(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## Unreleased\n\n## 0.1.0\n\n- Initial release.\n\n",
  );
  git(root, "add", "CHANGELOG.md");
  git(root, "commit", "-m", "chore: retain initial release notes");

  const prepared = await prepareRelease(root, acceptRelease, () => {}, { local: true });

  if (!prepared) throw new Error("Missing prepared release.");
  expect(git(root, "for-each-ref", "--format=%(contents:subject)", "refs/tags/v0.1.0")).toBe(
    "Release v0.1.0 [local]",
  );
  expect(git(root, "log", "-1", "--format=%s")).toBe("chore(release): v0.1.0 [local]");
  expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("");
  expect(await resumeLocalRelease(root, "v0.1.0")).toEqual(prepared);
});

it("still rejects unchanged release files when an earlier tag exists", async () => {
  const { root } = await fixture();
  await writeFile(
    join(root, "CHANGELOG.md"),
    "# Changelog\n\n## Unreleased\n\n## 0.1.0\n\n- Initial release.\n\n",
  );
  git(root, "add", "CHANGELOG.md");
  git(root, "commit", "-m", "chore: retain initial release notes");
  git(root, "tag", "v0.0.9-beta.1");
  const previous = git(root, "rev-parse", "HEAD");

  await rejects(release(root, ["0.1.0"]), /no version or changelog changes to commit/);

  expect(git(root, "rev-parse", "HEAD")).toBe(previous);
  expect(git(root, "tag", "--list")).toBe("v0.0.9-beta.1");
});

it("keeps prerelease notes until the matching stable release", async () => {
  const { root } = await fixture();
  await release(root, ["", "n"]);
  await addFeature(root);
  await release(root, ["0.2.0-beta.1", "n"]);
  expect(await readFile(join(root, "CHANGELOG.md"), "utf8")).toContain(
    "## Unreleased\n\n- Another feature.",
  );
  const { prompts } = await release(root, ["", "n"]);
  expect(prompts[0]).toContain("[0.2.0]");
  expect(await readFile(join(root, "CHANGELOG.md"), "utf8")).toContain(
    "## 0.2.0\n\n- Another feature.",
  );
});

it("can publish the existing initial version after a first prerelease", async () => {
  const { root } = await fixture();
  await release(root, ["0.1.0-beta.1", "n"]);
  const { prompts } = await release(root, ["", "n"]);
  expect(prompts[0]).toContain("[0.1.0]");
  const changelog = await readFile(join(root, "CHANGELOG.md"), "utf8");
  expect(changelog.match(/## 0\.1\.0/g)).toHaveLength(1);
  expect(changelog).toContain("- New feature.\n\n- Initial release.");
});

it("rejects an existing unmerged tag without modifying the release files", async () => {
  const { root } = await fixture();
  await release(root, ["", "n"]);
  git(root, "switch", "-c", "other");
  await writeFile(join(root, "other.txt"), "other branch\n");
  git(root, "add", "other.txt");
  git(root, "commit", "-m", "chore: other branch");
  git(root, "tag", "v0.2.0");
  git(root, "switch", "main");
  const head = git(root, "rev-parse", "HEAD");
  await rejects(release(root, ["0.2.0"]), /Tag v0\.2\.0 already exists/);
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(git(root, "status", "--porcelain")).toBe("");
});

it("preserves release-file changes made while choosing the version", async () => {
  const { root } = await fixture();
  const changelogPath = join(root, "CHANGELOG.md");
  const changed = `${await readFile(changelogPath, "utf8")}\n- Additional note.\n`;
  await rejects(
    prepareRelease(
      root,
      async () => {
        await writeFile(changelogPath, changed);
        return "";
      },
      () => {},
    ),
    /changed while preparing the release/,
  );
  expect(await readFile(changelogPath, "utf8")).toBe(changed);
  expect(git(root, "tag", "--list")).toBe("");
});

it("pushes the selected commit and tag only after confirmation", async () => {
  const { root, remote } = await fixture();
  await release(root, ["", "yes"]);
  expect(git(root, "--git-dir", remote, "rev-parse", "refs/heads/main")).toBe(
    git(root, "rev-parse", "HEAD"),
  );
  expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("v0.1.0");
});

it("reports a failed push and leaves the release commit and tag available", async () => {
  const { root, directory } = await fixture();
  git(root, "remote", "set-url", "origin", join(directory, "missing.git"));
  await rejects(release(root, ["", "yes"]), /The push failed; no force-push was attempted\./);
  expect(git(root, "tag", "--points-at", "HEAD")).toBe("v0.1.0");
  expect(git(root, "status", "--porcelain")).toBe("");
});

it("waits for pending fixture work before removing its directory", async () => {
  const { root } = await fixture();
  const child = Bun.spawn(
    [process.execPath, "-e", "process.stdout.write('ready'); process.stdin.resume()"],
    { cwd: root, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const work = trackFixtureWork(async () => {
    await child.exited;
  })();
  try {
    await child.stdout.getReader().read();
    const cleanup = cleanupFixtures();
    expect(
      await Promise.race([cleanup.then(() => "removed"), Bun.sleep(100).then(() => "waiting")]),
    ).toBe("waiting");
    expect(existsSync(root)).toBe(true);
    await child.stdin.end();
    await work;
    await cleanup;
    expect(existsSync(root)).toBe(false);
  } finally {
    if (child.exitCode === null) {
      await child.stdin.end();
      await child.exited;
    }
  }
}, 15_000);

const localPublicationTest =
  "prepares a local-publication tag without pushing and resumes the same commit";
it(
  localPublicationTest,
  trackIsolatedFixtureWork(localPublicationTest, async (stage) => {
    const { root, remote } = await fixture();
    stage("adding release routing");
    await addRouting(root);
    stage("preparing local release");
    const prepared = await prepareRelease(root, acceptRelease, () => {}, { local: true });
    if (!prepared) throw new Error("Missing prepared release.");
    expect(git(root, "for-each-ref", "--format=%(contents:subject)", "refs/tags/v0.1.0")).toBe(
      "Release v0.1.0 [local]",
    );
    expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("");
    stage("resuming local release");
    expect(await resumeLocalRelease(root, "v0.1.0")).toEqual(prepared);
    stage("pushing local release");
    await pushLocalRelease(root, prepared);
    expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("v0.1.0");
  }),
  45_000,
);

it("refuses to push a local tag whose revision lacks the workflow gate", async () => {
  const { root, remote } = await fixture();
  const prepared = await prepareRelease(root, acceptRelease, () => {}, { local: true });
  if (!prepared) throw new Error("Missing prepared release.");
  await rejects(
    pushLocalRelease(root, prepared),
    /does not contain the local-release workflow gate/,
  );
  expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("");
});

it("refuses a local tag when Linux packaging is not restricted to hosted releases", async () => {
  const { root, remote } = await fixture();
  await addRouting(root);
  const workflow = join(root, ".github", "workflows", "release.yml");
  await writeFile(
    workflow,
    (await readFile(workflow, "utf8")).replace(
      "linux:\n    needs: [route, checks]\n    if: needs.route.outputs.hosted == 'true'",
      "linux:\n    needs: [route, checks]",
    ),
  );
  git(root, "add", ".github");
  git(root, "commit", "-m", "test: remove release gate");
  const prepared = await prepareRelease(root, acceptRelease, () => {}, { local: true });
  if (!prepared) throw new Error("Missing prepared release.");
  await rejects(
    pushLocalRelease(root, prepared),
    /does not contain the local-release workflow gate/,
  );
  expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("");
});

it("refuses a local tag when the route checkout does not fetch tag objects", async () => {
  const { root, remote } = await fixture();
  await addRouting(root);
  const workflow = join(root, ".github", "workflows", "release.yml");
  const contents = await readFile(workflow, "utf8");
  expect(contents).toContain("        with:\n          fetch-depth: 0\n");
  await writeFile(workflow, contents.replace("        with:\n          fetch-depth: 0\n", ""));
  git(root, "add", ".github");
  git(root, "commit", "-m", "test: remove full checkout");
  const prepared = await prepareRelease(root, acceptRelease, () => {}, { local: true });
  if (!prepared) throw new Error("Missing prepared release.");
  await rejects(
    pushLocalRelease(root, prepared),
    /does not contain the local-release workflow gate/,
  );
  expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("");
});

it.each([
  {
    name: "tag restoration",
    original: 'git("fetch", "--quiet", "--no-tags", "--force", "origin", `+${ref}:${ref}`)',
    replacement: '""',
  },
  {
    name: "triggering commit verification",
    original: 'git("rev-parse", "--verify", `${ref}^{commit}`) !== sha',
    replacement: 'git("rev-parse", "--verify", `${ref}^{commit}`) === sha',
  },
])("refuses a local tag when the router lacks $name", async ({ original, replacement }) => {
  const { root, remote } = await fixture();
  await addRouting(root);
  const router = join(root, "tools", "release", "route.mjs");
  const contents = await readFile(router, "utf8");
  expect(contents).toContain(original);
  await writeFile(router, contents.replace(original, replacement));
  git(root, "add", "tools");
  git(root, "commit", "-m", "test: remove routing protection");
  const prepared = await prepareRelease(root, acceptRelease, () => {}, { local: true });
  if (!prepared) throw new Error("Missing prepared release.");
  await rejects(
    pushLocalRelease(root, prepared),
    /does not contain the local-release workflow gate/,
  );
  expect(git(root, "--git-dir", remote, "tag", "--list")).toBe("");
});

it("refuses to resume an ordinary tag or a tag no longer at HEAD", async () => {
  const { root } = await fixture();
  await release(root, ["", "n"]);
  await rejects(resumeLocalRelease(root, "v0.1.0"), /not an annotated local-publication tag/);
  await addFeature(root);
  await prepareRelease(root, acceptRelease, () => {}, { local: true });
  await addFeature(root);
  await rejects(resumeLocalRelease(root, "v0.2.0"), /must point to the current branch HEAD/);
});

const hostedRoutingTest = "routes ordinary and local tags using the hosted workflow entry point";
it(
  hostedRoutingTest,
  trackIsolatedFixtureWork(hostedRoutingTest, async (stage) => {
    const { root, directory } = await fixture();
    stage("preparing first release");
    await release(root, ["", "n"]);
    await addFeature(root);
    stage("preparing local release");
    await prepareRelease(root, acceptRelease, () => {}, { local: true });
    stage("pushing fixture tags");
    git(root, "tag", "v0.3.0");
    git(root, "push", "origin", "--tags");
    stage("routing fixture tags");
    for (const [tag, hosted] of [
      ["v0.1.0", "true"],
      ["v0.2.0", "false"],
      ["v0.3.0", "true"],
    ] as const) {
      expect(await routed(root, directory, tag, tag)).toBe(`hosted=${hosted}\n`);
    }
  }),
  45_000,
);

const overwrittenTagTest = "routes tags correctly after checkout overwrites the tag ref";
it(
  overwrittenTagTest,
  trackIsolatedFixtureWork(overwrittenTagTest, async (stage) => {
    const { root, directory } = await fixture();
    stage("preparing local release");
    const prepared = await prepareRelease(root, acceptRelease, () => {}, { local: true });
    if (!prepared) throw new Error("Missing prepared release.");
    stage("creating fixture checkouts");
    git(root, "tag", "-m", "Release v0.2.0", "v0.2.0");
    git(root, "tag", "v0.3.0");
    const checkout = join(directory, "checkout");
    await mkdir(checkout);
    git(checkout, "init");
    git(checkout, "remote", "add", "origin", root);
    git(
      checkout,
      "fetch",
      "--no-tags",
      "--depth=1",
      "origin",
      `+${prepared.commit}:refs/tags/${prepared.tag}`,
    );
    expect(git(checkout, "cat-file", "-t", `refs/tags/${prepared.tag}`)).toBe("commit");
    expect(await routed(checkout, directory, prepared.tag, "shallow")).toBe("hosted=false\n");

    const fullCheckout = join(directory, "full-checkout");
    await mkdir(fullCheckout);
    git(fullCheckout, "init");
    git(fullCheckout, "remote", "add", "origin", root);
    git(
      fullCheckout,
      "fetch",
      "--no-tags",
      "origin",
      "+refs/heads/*:refs/remotes/origin/*",
      "+refs/tags/*:refs/tags/*",
    );
    expect(git(fullCheckout, "cat-file", "-t", `refs/tags/${prepared.tag}`)).toBe("tag");
    git(
      fullCheckout,
      "fetch",
      "--no-tags",
      "origin",
      `+${prepared.commit}:refs/tags/${prepared.tag}`,
    );
    expect(git(fullCheckout, "cat-file", "-t", `refs/tags/${prepared.tag}`)).toBe("commit");
    expect(await routed(fullCheckout, directory, prepared.tag, "full-local")).toBe(
      "hosted=false\n",
    );
    git(fullCheckout, "fetch", "--no-tags", "origin", `+${prepared.commit}:refs/tags/v0.2.0`);
    expect(git(fullCheckout, "cat-file", "-t", "refs/tags/v0.2.0")).toBe("commit");
    expect(await routed(fullCheckout, directory, "v0.2.0", "full-ordinary")).toBe("hosted=true\n");
    expect(await routed(fullCheckout, directory, "v0.3.0", "full-lightweight")).toBe(
      "hosted=true\n",
    );
  }),
  45_000,
);

it.each(["moved", "deleted"] as const)(
  "refuses to route when the triggering tag was %s",
  async (change) => {
    const { root, directory } = await fixture();
    const tag = "v0.1.1";
    const sha = git(root, "rev-parse", "HEAD");
    git(root, "tag", "-m", `Release ${tag} [local]`, tag);
    const checkout = join(directory, "checkout");
    await mkdir(checkout);
    git(checkout, "init");
    git(checkout, "remote", "add", "origin", root);
    git(checkout, "fetch", "--no-tags", "origin", `+${sha}:refs/tags/${tag}`);
    if (change === "moved") {
      git(root, "commit", "--allow-empty", "-m", "test: move tag");
      git(root, "tag", "--force", "-m", `Release ${tag} [local]`, tag);
    } else {
      git(root, "tag", "-d", tag);
    }

    const output = join(directory, "route.output");
    const child = route(checkout, tag, output, sha);
    expect(child.exitCode).not.toBe(0);
    const error = new TextDecoder().decode(child.stderr);
    if (change === "moved") expect(error).toContain("no longer points to the triggering commit");
    else expect(error).toContain("couldn't find remote ref");
    expect(await Bun.file(output).exists()).toBe(false);
  },
);

it.each([
  { answer: "n", pushed: false },
  { answer: "yes", pushed: true },
])(
  "accepts interactive input through Vite Plus (push: $pushed)",
  async ({ answer, pushed }) => {
    const { root, remote, directory } = await fixture();
    const project = join(import.meta.dir, "..", "..");
    const fakeBin = join(directory, "bin");
    const fakeSource = join(import.meta.dir, "interactive-gh.fixture.ts");
    const fakeGh = join(fakeBin, process.platform === "win32" ? "gh.exe" : "gh");
    await mkdir(fakeBin);
    const compiled = Bun.spawnSync(
      [process.execPath, "build", "--compile", fakeSource, "--outfile", fakeGh],
      { cwd: root, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(compiled.exitCode).toBe(0);
    await mkdir(join(root, "node_modules"));
    await symlink(
      join(project, "node_modules", "vite-plus"),
      join(root, "node_modules", "vite-plus"),
      "junction",
    );
    await symlink(join(project, "tools"), join(root, "tools"), "junction");
    await copyFile(join(project, "vite.config.ts"), join(root, "vite.config.ts"));
    await writeFile(join(root, "package.json"), '{"name":"release-fixture","private":true}');

    const env = {
      ...process.env,
      PATH: `${fakeBin}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`,
      GH_CONFIG_DIR: fakeBin,
      GH_HOST: "fixture.invalid",
      GH_REPO: "fixture.invalid/example/project",
      GH_TOKEN: "",
      GITHUB_TOKEN: "",
      GH_ENTERPRISE_TOKEN: "",
      GITHUB_ENTERPRISE_TOKEN: "",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: join(root, "no-config"),
    };
    const probeCode = `if (Bun.which("gh") !== ${JSON.stringify(fakeGh)}) process.exit(1)`;
    const probe = Bun.spawnSync([process.execPath, "-e", probeCode], {
      cwd: root,
      env,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    expect(probe.exitCode).toBe(0);
    const child = Bun.spawn(["vp", "run", "release"], {
      cwd: root,
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    let output = "";
    let versionAnswered = false;
    let releaseAnswered = false;
    let pushAnswered = false;
    const read = async (stream: ReadableStream<Uint8Array>) => {
      for await (const chunk of stream) {
        output += new TextDecoder().decode(chunk);
        if (!versionAnswered && output.includes("Release version [")) {
          versionAnswered = true;
          await child.stdin.write("\n");
          await child.stdin.flush();
        }
        if (!releaseAnswered && output.includes("including changelog changes? [y/N]:")) {
          releaseAnswered = true;
          await child.stdin.write("yes\n");
          await child.stdin.flush();
        }
        if (!pushAnswered && output.includes(" to origin? [y/N]:")) {
          pushAnswered = true;
          await child.stdin.write(`${answer}\n`);
          await child.stdin.flush();
        }
      }
    };
    const timeout = setTimeout(() => child.kill(), 30_000);
    const [status] = await Promise.all([child.exited, read(child.stdout), read(child.stderr)]);
    clearTimeout(timeout);
    await child.stdin.end();
    expect({ status, versionAnswered, releaseAnswered, pushAnswered, output }).toMatchObject({
      status: 0,
      versionAnswered: true,
      releaseAnswered: true,
      pushAnswered: true,
    });
    expect(git(root, "tag", "--list")).toBe("v0.1.0");
    expect(git(root, "--git-dir", remote, "tag", "--list")).toBe(pushed ? "v0.1.0" : "");
  },
  45_000,
);
