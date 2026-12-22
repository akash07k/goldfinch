import { dlopen, FFIType, ptr } from "bun:ffi";
import { clearTimeout, setTimeout } from "node:timers";

const workerJob = "GOLDFINCH_RELEASE_TEST_JOB";
const workerDeadline = "GOLDFINCH_RELEASE_TEST_DEADLINE";
const jobAssignProcess = 0x0001;
const jobKillOnClose = 0x2000;
const jobBasicAccounting = 1;
const jobExtendedLimits = 9;
const fixtureStages = [
  "preparing fixture",
  "starting isolated release test",
  "adding release routing",
  "preparing local release",
  "resuming local release",
  "pushing local release",
  "preparing first release",
  "pushing fixture tags",
  "routing fixture tags",
  "creating fixture checkouts",
  "controlled stall",
] as const;
const safeStages: ReadonlySet<string> = new Set(fixtureStages);

export type FixtureStage = (typeof fixtureStages)[number];

export class FixtureStillRunning extends Error {}

function wide(value: string) {
  const result = new Uint16Array(value.length + 1);
  for (let index = 0; index < value.length; index++) result[index] = value.charCodeAt(index);
  return result;
}

function kernel32() {
  return dlopen("kernel32.dll", {
    CreateJobObjectW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    OpenJobObjectW: { args: [FFIType.u32, FFIType.i32, FFIType.ptr], returns: FFIType.ptr },
    SetInformationJobObject: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32],
      returns: FFIType.i32,
    },
    QueryInformationJobObject: {
      args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
      returns: FFIType.i32,
    },
    AssignProcessToJobObject: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    TerminateJobObject: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    GetCurrentProcess: { args: [], returns: FFIType.ptr },
    GetLastError: { args: [], returns: FFIType.u32 },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
  });
}

function windowsJob() {
  const library = kernel32();
  const api = library.symbols;
  const name = `Local\\goldfinch-release-test-${crypto.randomUUID()}`;
  const handle = api.CreateJobObjectW(null, ptr(wide(name)));
  if (!handle) throw new Error(`Cannot create release fixture job: ${api.GetLastError()}`);
  // These offsets use the Windows 64-bit job information layouts.
  const limits = new Uint8Array(144);
  new DataView(limits.buffer).setUint32(16, jobKillOnClose, true);
  if (!api.SetInformationJobObject(handle, jobExtendedLimits, ptr(limits), limits.length)) {
    const error = api.GetLastError();
    api.CloseHandle(handle);
    library.close();
    throw new Error(`Cannot configure release fixture job: ${error}`);
  }
  return {
    name,
    active() {
      const accounting = new Uint8Array(48);
      if (
        !api.QueryInformationJobObject(
          handle,
          jobBasicAccounting,
          ptr(accounting),
          accounting.length,
          null,
        )
      ) {
        throw new Error(`Cannot inspect release fixture job: ${api.GetLastError()}`);
      }
      return new DataView(accounting.buffer).getUint32(40, true);
    },
    terminate() {
      if (!api.TerminateJobObject(handle, 1)) {
        throw new Error(`Cannot stop release fixture job: ${api.GetLastError()}`);
      }
    },
    close() {
      if (!api.CloseHandle(handle)) {
        throw new Error(`Cannot close release fixture job: ${api.GetLastError()}`);
      }
      library.close();
    },
  };
}

export async function attachFixtureProcess() {
  const deadline = process.env[workerDeadline];
  if (!deadline || !Number.isFinite(Number(deadline)) || Number(deadline) <= 0) {
    throw new Error("Invalid release fixture deadline.");
  }
  if (process.platform === "win32") {
    const name = process.env[workerJob];
    if (!name) throw new Error("Missing release fixture job.");
    const library = kernel32();
    const api = library.symbols;
    const handle = api.OpenJobObjectW(jobAssignProcess, 0, ptr(wide(name)));
    if (!handle) throw new Error(`Cannot open release fixture job: ${api.GetLastError()}`);
    const assigned = api.AssignProcessToJobObject(handle, api.GetCurrentProcess());
    const error = assigned ? 0 : api.GetLastError();
    api.CloseHandle(handle);
    library.close();
    if (!assigned) throw new Error(`Cannot join release fixture job: ${error}`);
    return async () => {};
  }

  if (process.platform !== "linux") throw new Error("Unsupported release fixture platform.");
  const libc = dlopen("libc.so.6", { getpgrp: { args: [], returns: FFIType.i32 } });
  const group = libc.symbols.getpgrp();
  libc.close();
  if (group !== process.pid) throw new Error("Release fixture is not in its own process group.");
  const code = `
    const { dlopen, FFIType } = await import("bun:ffi");
    const libc = dlopen("libc.so.6", { getpgrp: { args: [], returns: FFIType.i32 } });
    const group = libc.symbols.getpgrp();
    libc.close();
    if (group !== Number(process.argv[2])) throw new Error("Invalid fixture watchdog group.");
    const timer = setTimeout(() => {
      console.error("Release fixture process timed out.");
      process.kill(0, "SIGKILL");
    }, Number(process.argv[1]));
    let input = "";
    for await (const chunk of Bun.stdin.stream()) input += new TextDecoder().decode(chunk);
    clearTimeout(timer);
    if (input !== "done") process.kill(0, "SIGKILL");
  `;
  const watchdog = Bun.spawn([process.execPath, "-e", code, deadline, String(group)], {
    stdin: "pipe",
    stdout: "ignore",
    stderr: "inherit",
  });
  return async () => {
    await watchdog.stdin.write("done");
    await watchdog.stdin.end();
    const status = await watchdog.exited;
    if (status !== 0) throw new Error(`Release fixture watchdog exited with ${status}.`);
  };
}

function groupExists(pid: number) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
    throw error;
  }
}

function stopGroup(pid: number) {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
}

async function untilStopped(isRunning: () => boolean) {
  const deadline = Date.now() + 3_000;
  while (isRunning() && Date.now() < deadline) await Bun.sleep(25);
  return !isRunning();
}

export async function runFixtureProcess(args: string[], env: NodeJS.ProcessEnv, timeoutMs: number) {
  const job = process.platform === "win32" ? windowsJob() : undefined;
  let stoppedSafely = false;
  let lastStage: string | undefined;
  const withStage = (message: string) =>
    `${message}${lastStage ? ` Last stage: ${lastStage}.` : ""}`;
  try {
    const child = Bun.spawn([process.execPath, ...args], {
      env: {
        ...env,
        [workerDeadline]: String(timeoutMs),
        ...(job ? { [workerJob]: job.name } : {}),
      },
      detached: !job,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const stdout = new Response(child.stdout).text();
    const stderr = (async () => {
      const decoder = new TextDecoder();
      let output = "";
      let pending = "";
      for await (const chunk of child.stderr) {
        const text = decoder.decode(chunk, { stream: true });
        output += text;
        pending += text;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          const stage = /^Release fixture stage: (.+)\.\r?$/.exec(line)?.[1];
          if (stage && safeStages.has(stage)) lastStage = stage;
        }
      }
      return output + decoder.decode();
    })();
    let cancelTimer = () => {};
    const status = await Promise.race([
      child.exited,
      new Promise<undefined>((resolve) => {
        const timer = setTimeout(resolve, timeoutMs + (job ? 0 : 5_000));
        cancelTimer = () => clearTimeout(timer);
      }),
    ]);
    cancelTimer();
    if (status === undefined) {
      if (job) {
        job.terminate();
        await Promise.race([child.exited, Bun.sleep(3_000)]);
      } else if (process.platform === "linux") {
        stopGroup(child.pid);
      }
      if (child.exitCode === null) child.kill();
      const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(3_000)]);
      if (!exited) throw new FixtureStillRunning(withStage("Release fixture worker did not stop."));
    }

    const isRunning = () => (job ? job.active() > 0 : groupExists(child.pid));
    const processesOutlivedWorker = !(await untilStopped(isRunning));
    if (processesOutlivedWorker) {
      if (job) job.terminate();
      else if (process.platform === "linux") stopGroup(child.pid);
      if (!(await untilStopped(isRunning))) {
        throw new FixtureStillRunning(withStage("Release fixture processes did not stop."));
      }
    }
    const output = await Promise.race([
      Promise.all([stdout, stderr]),
      Bun.sleep(3_000).then(() => undefined),
    ]);
    if (!output) throw new FixtureStillRunning(withStage("Release fixture output remained open."));
    stoppedSafely = true;
    if (status === undefined || status !== 0 || processesOutlivedWorker) {
      const reason = processesOutlivedWorker
        ? "left processes running"
        : status === undefined
          ? "timed out"
          : `failed with exit ${status}`;
      throw new Error(`Release fixture ${reason}.\n${output[0]}\n${output[1]}`);
    }
  } catch (error) {
    if (!stoppedSafely && !(error instanceof FixtureStillRunning)) {
      throw new FixtureStillRunning(
        withStage("Could not confirm release fixture processes stopped."),
        { cause: error },
      );
    }
    throw error;
  } finally {
    job?.close();
  }
}
