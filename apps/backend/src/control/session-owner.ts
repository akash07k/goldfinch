import { dlopen, FFIType, ptr } from "bun:ffi";

const synchronize = 0x00100000;

export function holdSessionOwner(name: string) {
  if (process.platform !== "win32") throw new Error("Windows session ownership is unavailable");
  if (name.includes("\0")) throw new Error("Session ownership name contains a null character");

  const library = dlopen("kernel32.dll", {
    OpenMutexW: {
      args: [FFIType.u32, FFIType.i32, FFIType.ptr],
      returns: FFIType.ptr,
    },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    GetLastError: { args: [], returns: FFIType.u32 },
  });
  const wideName = new Uint16Array(name.length + 1);
  for (let index = 0; index < name.length; index++) wideName[index] = name.charCodeAt(index);
  const handle = library.symbols.OpenMutexW(synchronize, 0, ptr(wideName));
  if (handle === null) {
    const code = library.symbols.GetLastError();
    library.close();
    throw new Error(`Cannot hold the Windows session owner (error ${code})`);
  }

  let closed = false;
  return {
    close() {
      if (closed) return;
      if (library.symbols.CloseHandle(handle) === 0) {
        throw new Error(
          `Cannot release the Windows session owner (error ${library.symbols.GetLastError()})`,
        );
      }
      closed = true;
      library.close();
    },
  };
}
