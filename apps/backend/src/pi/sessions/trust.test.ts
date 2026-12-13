import { afterEach, describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { testTempRoot } from "../../test-support/temp";
import { isProjectTrusted } from "../project-trust";
import { ProjectTrustStore as GoldfinchTrustStore } from "../project-trust-store";
import { assertIsolatedProject, windowsShortPath } from "../test-fixture";
import { resolveProjectTrust } from "./trust";

const fixtures: string[] = [];

async function fixture() {
  const root = await realpath(await mkdtemp(join(testTempRoot(), "goldfinch-pi-trust-")));
  fixtures.push(root);
  const cwd = join(root, "project", "child");
  const agentDir = join(root, "agent");
  assertIsolatedProject(cwd);
  await mkdir(join(cwd, ".pi", "extensions"), { recursive: true });
  return { root, cwd, agentDir, store: new ProjectTrustStore(agentDir) };
}

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true });
});

describe("project trust", () => {
  for (const trusted of [true, false]) {
    it.skipIf(process.platform !== "win32")(
      `recognizes ${trusted ? "trust" : "denial"} across Windows short and long paths`,
      async () => {
        const { cwd, agentDir } = await fixture();
        const short = windowsShortPath(cwd);
        expect(await realpath(short)).toBe(cwd);

        expect(await resolveProjectTrust(short, agentDir, async () => trusted)).toBe(trusted);
        expect(isProjectTrusted(short, agentDir)).toBe(trusted);
        expect(isProjectTrusted(cwd, agentDir)).toBe(trusted);
        if (!trusted) expect(isProjectTrusted(short, agentDir, true)).toBe(false);
        for (const path of [short, cwd]) {
          expect(
            await resolveProjectTrust(path, agentDir, async () => {
              throw new Error("A saved decision should not prompt again.");
            }),
          ).toBe(trusted);
        }
      },
    );

    it.skipIf(process.platform !== "win32")(
      `recognizes a Pi-written short-path ${trusted ? "trust" : "denial"}`,
      async () => {
        const { cwd, agentDir, store } = await fixture();
        const short = windowsShortPath(cwd);
        store.set(short, trusted);
        expect(store.get(cwd)).toBeNull();
        expect(isProjectTrusted(cwd, agentDir, true)).toBe(trusted);
        expect(
          await resolveProjectTrust(cwd, agentDir, async () => {
            throw new Error("A Pi-written decision should not prompt again.");
          }),
        ).toBe(trusted);
      },
    );

    it(`uses an inherited saved ${trusted ? "trust" : "denial"} without prompting`, async () => {
      const { root, cwd, agentDir, store } = await fixture();
      store.set(join(root, "project"), trusted);
      let prompted = false;
      const result = await resolveProjectTrust(cwd, agentDir, async () => {
        prompted = true;
        return !trusted;
      });
      expect(result).toBe(trusted);
      expect(prompted).toBe(false);
    });

    it(`saves a new ${trusted ? "trust" : "denial"} in Pi's store`, async () => {
      const { cwd, agentDir, store } = await fixture();
      const requested: string[] = [];
      const result = await resolveProjectTrust(cwd, agentDir, async (path) => {
        requested.push(path);
        return trusted;
      });
      expect(result).toBe(trusted);
      expect(requested).toEqual([cwd]);
      expect(store.get(cwd)).toBe(trusted);
    });
  }

  it.skipIf(process.platform !== "win32")(
    "recognizes parent trust through Windows short and long paths",
    async () => {
      const { cwd, agentDir } = await fixture();
      const short = windowsShortPath(cwd);
      expect(await resolveProjectTrust(short, agentDir, async () => "trust-parent")).toBe(true);
      for (const path of [short, cwd]) {
        expect(
          await resolveProjectTrust(path, agentDir, async () => {
            throw new Error("An inherited decision should not prompt again.");
          }),
        ).toBe(true);
      }
    },
  );

  it.skipIf(process.platform !== "win32")(
    "recognizes a parent denial through Windows short and long paths",
    async () => {
      const { cwd, agentDir, store } = await fixture();
      const short = windowsShortPath(cwd);
      store.set(dirname(cwd), false);
      for (const path of [short, cwd]) {
        expect(
          await resolveProjectTrust(path, agentDir, async () => {
            throw new Error("An inherited decision should not prompt again.");
          }),
        ).toBe(false);
      }
    },
  );

  it.skipIf(process.platform !== "win32")(
    "uses the nearest Pi-written decision across path aliases",
    async () => {
      const { cwd, agentDir, store } = await fixture();
      const short = windowsShortPath(cwd);
      store.set(dirname(short), false);
      expect(isProjectTrusted(cwd, agentDir, true)).toBe(false);
      store.set(dirname(cwd), true);
      store.set(cwd, true);
      expect(isProjectTrusted(short, agentDir)).toBe(true);
      store.set(short, false);
      expect(() => isProjectTrusted(cwd, agentDir, true)).toThrow(/conflicting/i);
      await rejects(
        resolveProjectTrust(cwd, agentDir, async () => true),
        /conflicting/i,
      );
    },
  );

  it.skipIf(process.platform !== "win32")(
    "updates all equivalent decisions without altering unrelated entries",
    async () => {
      const { cwd, agentDir, store, root } = await fixture();
      const short = windowsShortPath(cwd);
      const unrelated = join(root, "unrelated");
      await mkdir(unrelated);
      store.set(short, true);
      store.set(cwd, false);
      store.set(unrelated, true);
      new GoldfinchTrustStore(agentDir).set(cwd, false);
      expect(store.get(short)).toBe(false);
      expect(store.get(cwd)).toBe(false);
      expect(store.get(unrelated)).toBe(true);

      new GoldfinchTrustStore(agentDir).setMany([
        { path: dirname(cwd), decision: true },
        { path: cwd, decision: null },
      ]);
      const contents = JSON.parse(await readFile(join(agentDir, "trust.json"), "utf8"));
      expect(contents[short]).toBeUndefined();
      expect(contents[cwd]).toBeUndefined();
      expect(isProjectTrusted(cwd, agentDir)).toBe(true);
      expect(store.get(unrelated)).toBe(true);
    },
  );

  it.skipIf(process.platform !== "win32")(
    "reports malformed entries and leaves the trust store unchanged",
    async () => {
      const { cwd, agentDir } = await fixture();
      await mkdir(agentDir);
      const trustPath = join(agentDir, "trust.json");
      const contents = JSON.stringify({ [cwd]: "yes" });
      await writeFile(trustPath, contents);
      expect(() => isProjectTrusted(cwd, agentDir, true)).toThrow(/Invalid trust store/);
      expect(() => new GoldfinchTrustStore(agentDir).set(cwd, true)).toThrow(/Invalid trust store/);
      expect(await readFile(trustPath, "utf8")).toBe(contents);
    },
  );

  it.skipIf(process.platform !== "win32")(
    "coordinates reads and writes with Pi's trust-store lock",
    async () => {
      const { cwd, agentDir, store } = await fixture();
      store.set(cwd, false);
      const trustPath = join(agentDir, "trust.json");
      const release = lockfile.lockSync(agentDir, {
        realpath: false,
        lockfilePath: `${trustPath}.lock`,
      });
      try {
        expect(() => isProjectTrusted(cwd, agentDir, true)).toThrow();
        expect(() => new GoldfinchTrustStore(agentDir).set(cwd, true)).toThrow();
      } finally {
        release();
      }
      expect(store.get(cwd)).toBe(false);
    },
  );

  it("recognizes decisions through a directory symlink", async () => {
    const { root, cwd, agentDir } = await fixture();
    const link = join(root, "project-link");
    await symlink(cwd, link, process.platform === "win32" ? "junction" : "dir");
    expect(await resolveProjectTrust(link, agentDir, async () => false)).toBe(false);
    expect(isProjectTrusted(link, agentDir)).toBe(false);
    expect(await resolveProjectTrust(cwd, agentDir, async () => true)).toBe(false);
  });

  for (const [setting, trusted] of [
    ["always", true],
    ["never", false],
  ] as const) {
    it(`honors the global ${setting} default without saving or prompting`, async () => {
      const { cwd, agentDir, store } = await fixture();
      await mkdir(agentDir, { recursive: true });
      await writeFile(
        join(agentDir, "settings.json"),
        JSON.stringify({ defaultProjectTrust: setting }),
      );
      let prompted = false;
      expect(
        await resolveProjectTrust(cwd, agentDir, async () => {
          prompted = true;
          return !trusted;
        }),
      ).toBe(trusted);
      expect(prompted).toBe(false);
      expect(store.get(cwd)).toBeNull();
      store.set(cwd, !trusted);
      expect(await resolveProjectTrust(cwd, agentDir, async () => trusted)).toBe(!trusted);
    });
  }

  for (const [choice, trusted] of [
    ["trust-session", true],
    ["deny-session", false],
  ] as const) {
    it(`keeps ${choice} out of the shared store`, async () => {
      const { cwd, agentDir, store } = await fixture();
      expect(await resolveProjectTrust(cwd, agentDir, async () => choice)).toBe(trusted);
      expect(store.get(cwd)).toBeNull();
    });
  }

  it("offers and saves trust for the real parent directory", async () => {
    const { cwd, agentDir, store } = await fixture();
    const parent = dirname(await realpath(cwd));
    expect(
      await resolveProjectTrust(cwd, agentDir, async (_cwd, offeredParent) => {
        expect(offeredParent).toBe(parent);
        return "trust-parent";
      }),
    ).toBe(true);
    expect(store.getEntry(cwd)).toEqual({ path: parent, decision: true });
  });

  it("reports invalid global settings rather than assuming a trust default", async () => {
    const { cwd, agentDir } = await fixture();
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(agentDir, "settings.json"), "{invalid");
    await rejects(
      resolveProjectTrust(cwd, agentDir, async () => true),
      /Cannot load global Pi settings/,
    );
  });

  it("does not ask or save when no protected resources exist", async () => {
    const root = await mkdtemp(join(testTempRoot(), "goldfinch-pi-trust-"));
    fixtures.push(root);
    const cwd = join(root, "empty");
    const agentDir = join(root, "agent");
    await mkdir(cwd);
    assertIsolatedProject(cwd);
    let prompted = false;
    expect(
      await resolveProjectTrust(cwd, agentDir, async () => {
        prompted = true;
        return false;
      }),
    ).toBe(true);
    expect(prompted).toBe(false);
    expect(new ProjectTrustStore(agentDir).get(cwd)).toBeNull();
  });

  it("does not save or grant trust when the prompt is canceled", async () => {
    const { cwd, agentDir, store } = await fixture();
    expect(await resolveProjectTrust(cwd, agentDir, async () => undefined)).toBeUndefined();
    expect(store.get(cwd)).toBeNull();
  });

  it("reports a trust-store failure without replacing its contents", async () => {
    const { cwd, agentDir } = await fixture();
    const trustFile = join(agentDir, "trust.json");
    await rejects(
      resolveProjectTrust(cwd, agentDir, async () => {
        await writeFile(trustFile, "invalid");
        return true;
      }),
      /Failed to read trust store/,
    );
    expect(await readFile(trustFile, "utf8")).toBe("invalid");
  });
});
