import { afterEach, describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { isProjectTrusted } from "../project-trust";
import { windowsShortPath } from "../test-fixture";
import { resolveProjectTrust } from "./trust";

const fixtures: string[] = [];

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "goldfinch-pi-trust-")));
  fixtures.push(root);
  const cwd = join(root, "project", "child");
  const agentDir = join(root, "agent");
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
    const root = await mkdtemp(join(tmpdir(), "goldfinch-pi-trust-"));
    fixtures.push(root);
    const cwd = join(root, "empty");
    const agentDir = join(root, "agent");
    await mkdir(cwd);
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
