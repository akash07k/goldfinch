import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AgentSession,
  hasTrustRequiringProjectResources,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { removeTestDirectory } from "../../../../tools/test-temp";
import { testTempRoot } from "../test-support/temp";

const originalEnv = process.env;
const originalFetch = globalThis.fetch;
const temporaryKeys = ["TMPDIR", "TEMP", "TMP"] as const;
let originalTemporaryValues: (string | undefined)[] | undefined;
const fixtures: string[] = [];
const allowedOrigins = new Set<string>();

function assertFixtureOrigin(input: string | URL | Request) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!allowedOrigins.has(url.origin)) {
    throw new Error(`Pi fixture blocked request to ${url.origin}`);
  }
}

const fixtureFetch: typeof fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    assertFixtureOrigin(input);
    return originalFetch(input, { ...init, redirect: "error" });
  },
  {
    preconnect: (...args: Parameters<typeof fetch.preconnect>) => {
      assertFixtureOrigin(args[0]);
      return originalFetch.preconnect(...args);
    },
  },
);

export function allowFixtureOrigin(input: string | URL) {
  const url = new URL(input);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port) {
    throw new Error("Pi fixture requires an explicit local HTTP origin.");
  }
  allowedOrigins.add(url.origin);
}

export function guardFixtureNetwork() {
  globalThis.fetch = fixtureFetch;
}

export function windowsShortPath(path: string) {
  const command = Bun.spawnSync(
    [process.env.ComSpec ?? "cmd.exe", "/d", "/c", "for %I in (%TRUST_TEST_PATH%) do @echo %~sI"],
    {
      env: { ...process.env, TRUST_TEST_PATH: `"${path}"` },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  if (command.exitCode !== 0)
    throw new Error(`Could not resolve a Windows short path: ${command.stderr.toString()}`);
  const short = command.stdout.toString().trim();
  if (short.toLowerCase() === path.toLowerCase())
    throw new Error("Windows short-name support is unavailable for the trust test fixture.");
  return short;
}

type Assistant = Extract<
  NonNullable<AgentSession["state"]["streamingMessage"]>,
  { role: "assistant" }
>;
type TranscriptContext = Parameters<NonNullable<AgentSession["agent"]["streamFunction"]>>[1];

export async function loadFaux(): Promise<{
  normalizeContext: (context: Omit<TranscriptContext, symbol>) => TranscriptContext;
  fauxProvider: (options?: {
    provider?: string;
    api?: string;
    tokensPerSecond?: number;
    tokenSize?: { min: number; max: number };
  }) => {
    provider: {
      streamSimple: NonNullable<
        NonNullable<ReturnType<AgentSession["modelRuntime"]["getProvider"]>>["streamSimple"]
      >;
    };
    state: { callCount: number };
    setResponses: (responses: (Assistant | (() => Promise<Assistant>))[]) => void;
  };
  fauxAssistantMessage: (
    content: string | Assistant["content"],
    options?: { stopReason?: Assistant["stopReason"]; errorMessage?: string },
  ) => Assistant;
  fauxToolCall: (name: string, args: Record<string, unknown>) => Assistant["content"][number];
}> {
  return import(
    import.meta.resolve(
      "@earendil-works/pi-ai",
      fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent")),
    )
  );
}

export function assertIsolatedProject(cwd: string) {
  let directory = cwd;
  while (true) {
    for (const name of ["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"]) {
      if (existsSync(join(directory, name))) {
        throw new Error(
          `Pi test fixture would read context outside its isolated project: ${directory}`,
        );
      }
    }
    if (existsSync(join(directory, ".agents", "skills"))) {
      throw new Error("Pi test fixture has project resources outside its isolated directory");
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  if (hasTrustRequiringProjectResources(cwd)) {
    throw new Error("Pi test fixture has project resources outside its isolated directory");
  }
}

export async function fixture(auth = true, parentOverride?: string) {
  guardFixtureNetwork();
  const configuredParent = parentOverride ?? originalEnv.GOLDFINCH_PI_FIXTURE_PARENT;
  if (configuredParent !== undefined && !isAbsolute(configuredParent))
    throw new Error("Pi fixture parent must be an absolute path.");
  const fixtureRoot = await realpath(testTempRoot());
  const parent = configuredParent ? await realpath(configuredParent) : fixtureRoot;
  const relativeParent = relative(fixtureRoot, parent);
  if (
    relativeParent === ".." ||
    relativeParent.startsWith(`..${sep}`) ||
    isAbsolute(relativeParent)
  )
    throw new Error("Pi fixture parent must be inside the Goldfinch fixture root.");
  const root = await mkdtemp(join(parent, "goldfinch-pi-test-"));
  fixtures.push(root);
  const cwd = join(root, "project");
  const agentDir = join(root, "home", "agent");
  const temporary = join(root, "temp");
  await mkdir(cwd);
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await mkdir(temporary);
  originalTemporaryValues ??= temporaryKeys.map((key) => originalEnv[key]);
  for (const key of temporaryKeys) originalEnv[key] = temporary;
  process.env = {
    HOME: join(root, "home"),
    USERPROFILE: join(root, "home"),
    PI_CODING_AGENT_DIR: agentDir,
    PI_OFFLINE: "1",
    PATH: originalEnv.PATH,
    SYSTEMROOT: originalEnv.SYSTEMROOT,
    TEMP: temporary,
    TMP: temporary,
    TMPDIR: temporary,
  };
  assertIsolatedProject(cwd);
  if (auth) {
    await writeFile(
      join(agentDir, "auth.json"),
      JSON.stringify({ anthropic: { type: "api_key", key: "fixture-key" } }),
    );
  }
  const projectExtensions = join(cwd, ".pi", "extensions");
  await mkdir(projectExtensions, { recursive: true });
  const marker = join(root, "started");
  await writeFile(
    join(projectExtensions, "fixture.js"),
    `import { writeFileSync } from "node:fs";
     export default (pi) => pi.on("session_start", () => writeFileSync(${JSON.stringify(marker)}, "started"));`,
  );
  return { root, cwd, agentDir, marker, manager: SessionManager.inMemory(cwd) };
}

export async function cleanupFixtures() {
  process.env = originalEnv;
  const previous = originalTemporaryValues;
  if (previous) {
    temporaryKeys.forEach((key, index) => {
      const value = previous[index];
      if (value === undefined) delete originalEnv[key];
      else originalEnv[key] = value;
    });
    originalTemporaryValues = undefined;
  }
  globalThis.fetch = originalFetch;
  allowedOrigins.clear();
  for (const root of fixtures.splice(0)) {
    try {
      await removeTestDirectory(root);
    } catch (error) {
      let remaining: string[];
      try {
        remaining = await readdir(root, { recursive: true });
      } catch (inspectionError) {
        throw new AggregateError(
          [error, inspectionError],
          `Could not remove or inspect Pi fixture ${root}`,
        );
      }
      throw new Error(
        `Could not remove Pi fixture ${root}; remaining paths: ${JSON.stringify(remaining)}`,
        { cause: error },
      );
    }
  }
}
