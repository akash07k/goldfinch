type NativeTestSteps = {
  prepare(): Promise<void>;
  warn(): Promise<void>;
  wait(milliseconds: number): Promise<void>;
  test(): Promise<void>;
  done(): Promise<void>;
};

export async function runNativeTests(steps: NativeTestSteps) {
  await steps.prepare();
  await steps.warn();
  await steps.wait(5_000);
  try {
    await steps.test();
  } catch (error) {
    try {
      await steps.done();
    } catch (soundError) {
      throw new AggregateError([error, soundError], "Native tests and completion signal failed");
    }
    throw error;
  }
  await steps.done();
}

async function cargo(...args: string[]) {
  const child = Bun.spawn(["cargo", ...args], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  });
  const status = await child.exited;
  if (status !== 0) throw new Error(`cargo ${args.join(" ")} failed with exit code ${status}`);
}

async function beep(frequency: number) {
  const script = `$ErrorActionPreference = 'Stop'; 1..3 | ForEach-Object { [Console]::Beep(${frequency}, 250); if ($_ -lt 3) { Start-Sleep -Milliseconds 100 } }`;
  const child = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [status, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (status !== 0) throw new Error(`Cannot play native test signal: ${error.trim()}`);
}

async function main() {
  if (process.platform !== "win32") {
    await cargo("test", "-p", "goldfinch");
    return;
  }
  await runNativeTests({
    prepare: () => cargo("test", "-p", "goldfinch", "--no-run"),
    async warn() {
      console.log("Native tests will open windows. Testing starts five seconds after the signal.");
      await beep(1_200);
    },
    wait: (milliseconds) => Bun.sleep(milliseconds),
    test: () => cargo("test", "-p", "goldfinch"),
    async done() {
      await beep(400);
      console.log("Native tests have finished.");
    },
  });
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
