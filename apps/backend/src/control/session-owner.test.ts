import { describe, expect, it } from "bun:test";
import { dlopen, FFIType, ptr } from "bun:ffi";
import { pathToFileURL } from "node:url";
import { readTextUntil } from "../test-support/streams";
import { holdSessionOwner } from "./session-owner";

describe.skipIf(process.platform !== "win32")("backend session ownership", () => {
  it("fails if the native owner does not exist or the name is malformed", () => {
    expect(() => holdSessionOwner(`Local\\goldfinch-missing-${crypto.randomUUID()}`)).toThrow(
      "Cannot hold the Windows session owner",
    );
    expect(() => holdSessionOwner("Local\\goldfinch\0other")).toThrow("null character");
  });

  it("keeps the session marker alive after the native owner releases its handle", async () => {
    const library = dlopen("kernel32.dll", {
      CreateMutexW: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.ptr },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
      GetLastError: { args: [], returns: FFIType.u32 },
    });
    const name = `Local\\goldfinch-test-${process.pid}-${crypto.randomUUID()}`;
    const wideName = new Uint16Array(name.length + 1);
    for (let index = 0; index < name.length; index++) wideName[index] = name.charCodeAt(index);
    const create = () => library.symbols.CreateMutexW(null, 0, ptr(wideName));
    const nativeHandle = create();
    if (nativeHandle === null) throw new Error("Cannot create isolated test owner");
    let nativeHandleOpen = true;
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { holdSessionOwner } = await import(process.env.OWNER_MODULE);
         const owner = holdSessionOwner(process.env.OWNER_NAME);
         process.stdout.write("ready\\n");
         for await (const chunk of process.stdin) {}
         owner.close();`,
      ],
      {
        env: {
          ...process.env,
          OWNER_MODULE: pathToFileURL(`${import.meta.dir}\\session-owner.ts`).href,
          OWNER_NAME: name,
        },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    try {
      const reader = child.stdout.getReader();
      expect(await readTextUntil(reader, "ready")).toContain("ready");
      expect(library.symbols.CloseHandle(nativeHandle)).not.toBe(0);
      nativeHandleOpen = false;
      const whileChildLives = create();
      const whileChildError = library.symbols.GetLastError();
      expect(whileChildLives).not.toBeNull();
      expect(whileChildError).toBe(183);
      if (whileChildLives !== null)
        expect(library.symbols.CloseHandle(whileChildLives)).not.toBe(0);
      await child.stdin.end();
      expect(await child.exited).toBe(0);
      const afterChild = create();
      const afterChildError = library.symbols.GetLastError();
      expect(afterChild).not.toBeNull();
      expect(afterChildError).not.toBe(183);
      if (afterChild !== null) expect(library.symbols.CloseHandle(afterChild)).not.toBe(0);
    } finally {
      if (child.exitCode === null) child.kill();
      try {
        await child.stdin.end();
      } catch {}
      await child.exited;
      if (nativeHandleOpen) {
        expect(library.symbols.CloseHandle(nativeHandle)).not.toBe(0);
      }
      library.close();
    }
  });
});
