import { describe, expect, it } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { rejects } from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { type BackendControl, validateBackendControl } from "contracts";
import { encodeFrame, FrameDecoder } from "../control/frame";
import { testTempRoot } from "../test-support/temp";
import { within } from "../test-support/wait";

async function* controls(socket: Socket): AsyncGenerator<BackendControl> {
  const decoder = new FrameDecoder();
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    for (const payload of decoder.push(chunk)) {
      yield validateBackendControl(JSON.parse(new TextDecoder().decode(payload)));
    }
  }
  decoder.finish();
}

// Kills a child that a broken disconnect path would otherwise leave running.
async function exited(child: { exited: Promise<number>; kill(): void }) {
  await within(child.exited, "the backend to exit during cleanup", 5_000).catch(() => child.kill());
  await child.exited;
}

describe.skipIf(process.platform !== "win32")("backend process", () => {
  it.each(["stdin", "control"] as const)(
    "holds the owner, serves the listener, and exits on %s disconnect",
    async (disconnected) => {
      const root = await mkdtemp(join(testTempRoot(), "goldfinch-process-test-"));
      const runDirectory = join(root, "logs");
      await mkdir(runDirectory);
      await mkdir(join(root, "agent"));
      const entry = join(root, "entry.ts");
      await writeFile(
        entry,
        `const denyNetwork = () => { throw new Error("Fixture blocked backend network access"); };
         globalThis.fetch = Object.assign(denyNetwork, { preconnect: denyNetwork });
         await import(${JSON.stringify(join(import.meta.dir, "..", "main.ts"))});`,
      );

      const library = dlopen("kernel32.dll", {
        CreateMutexW: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.ptr },
        CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
        GetLastError: { args: [], returns: FFIType.u32 },
      });
      const ownerName = `Local\\goldfinch-test-${crypto.randomUUID()}`;
      const wideName = new Uint16Array(ownerName.length + 1);
      for (let index = 0; index < ownerName.length; index++) {
        wideName[index] = ownerName.charCodeAt(index);
      }
      const owner = library.symbols.CreateMutexW(null, 0, ptr(wideName));
      if (owner === null) throw new Error("Cannot create isolated test owner");
      let ownerOpen = true;
      const pipe = `\\\\.\\pipe\\goldfinch-test-${crypto.randomUUID()}`;
      const server = createServer();
      const connected = Promise.withResolvers<Socket>();
      server.once("connection", (socket) => connected.resolve(socket));
      server.listen(pipe);
      await once(server, "listening");
      const child = Bun.spawn([process.execPath, entry, ownerName, pipe], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          SYSTEMROOT: process.env.SYSTEMROOT,
          SYSTEMDRIVE: process.env.SYSTEMDRIVE,
          WINDIR: process.env.WINDIR,
          HOME: join(root, "home"),
          USERPROFILE: join(root, "home"),
          APPDATA: join(root, "home"),
          LOCALAPPDATA: join(root, "home"),
          PROGRAMDATA: join(root, "home"),
          PI_CODING_AGENT_DIR: join(root, "agent"),
          PI_OFFLINE: "1",
          TEMP: root,
          TMP: root,
        },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      let peer: Socket | undefined;
      try {
        peer = await Promise.race([
          connected.promise,
          child.exited.then((code) => {
            throw new Error(`Backend exited before connecting: ${code}`);
          }),
        ]);
        const messages = controls(peer);
        expect((await messages.next()).value).toEqual({ type: "owner-held" });
        expect(library.symbols.CloseHandle(owner)).not.toBe(0);
        ownerOpen = false;
        const markerWhileChildRuns = library.symbols.CreateMutexW(null, 0, ptr(wideName));
        const existing = library.symbols.GetLastError();
        expect(markerWhileChildRuns).not.toBeNull();
        expect(existing).toBe(183);
        if (markerWhileChildRuns !== null) library.symbols.CloseHandle(markerWhileChildRuns);
        await rejects(Bun.file(join(root, "data", "settings.toml")).text());
        const start = {
          type: "start",
          dataRoot: join(root, "data"),
          runDirectory,
          runId: "test-run",
          soundsDirectory: join(root, "sounds"),
          appVersion: "0.1.0",
        };
        await child.stdin.write(encodeFrame(new TextEncoder().encode(JSON.stringify(start))));
        expect((await messages.next()).value).toEqual({ type: "log-level", debug: false });
        const ready = (await messages.next()).value;
        if (!ready || ready.type !== "ready") throw new Error("Missing backend readiness");
        expect((await messages.next()).value).toEqual({
          type: "local-network-status",
          active: false,
        });
        expect((await fetch(`${ready.endpoint}/api/settings/sound-themes`)).status).toBe(200);
        if (disconnected === "stdin") await child.stdin.end();
        else peer.destroy();
        expect(
          await within(child.exited, `the backend to exit after ${disconnected} disconnect`),
        ).toBe(disconnected === "stdin" ? 0 : 1);
        await rejects(fetch(ready.endpoint));
        const markerAfterExit = library.symbols.CreateMutexW(null, 0, ptr(wideName));
        const afterExit = library.symbols.GetLastError();
        expect(markerAfterExit).not.toBeNull();
        expect(afterExit).not.toBe(183);
        if (markerAfterExit !== null) library.symbols.CloseHandle(markerAfterExit);
        const stderr = await new Response(child.stderr).text();
        expect(stderr).toBe(
          disconnected === "stdin" ? "" : "Backend startup or shutdown failed.\n",
        );
      } finally {
        await child.stdin.end();
        await exited(child);
        peer?.destroy();
        server.close();
        if (ownerOpen) library.symbols.CloseHandle(owner);
        library.close();
        await rm(root, { recursive: true });
      }
    },
  );

  it("reports failure when the native session owner is missing", async () => {
    const ownerName = `Local\\goldfinch-missing-${crypto.randomUUID()}`;
    const pipe = `\\\\.\\pipe\\goldfinch-test-${crypto.randomUUID()}`;
    const server = createServer();
    const connected = Promise.withResolvers<Socket>();
    server.once("connection", (socket) => connected.resolve(socket));
    server.listen(pipe);
    await once(server, "listening");
    const child = Bun.spawn(
      [process.execPath, join(import.meta.dir, "..", "main.ts"), ownerName, pipe],
      { stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    let peer: Socket | undefined;
    try {
      peer = await Promise.race([
        connected.promise,
        child.exited.then((code) => {
          throw new Error(`Backend exited before connecting: ${code}`);
        }),
      ]);
      expect((await controls(peer).next()).value).toEqual({
        type: "startup-failure",
        kind: "control",
        message: "Cannot hold the Windows session owner.",
      });
      expect(await within(child.exited, "the unowned backend to exit")).toBe(1);
    } finally {
      await child.stdin.end();
      await exited(child);
      peer?.destroy();
      server.close();
    }
  });
});
