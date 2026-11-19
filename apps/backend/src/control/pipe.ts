import { createConnection } from "node:net";
import { finished } from "node:stream/promises";
import type { BackendControl } from "contracts";
import { encodeBackendControl } from "./messages";

export async function connectControlPipe(path: string) {
  const socket = createConnection(path);
  let pipeError: Error | undefined;
  socket.on("error", (error) => {
    pipeError ??= error;
  });
  const closed = new Promise<Error | undefined>((resolve) => {
    socket.once("close", () => resolve(pipeError));
  });
  await new Promise<void>((resolve, reject) => {
    const connected = () => {
      socket.off("error", failed);
      resolve();
    };
    const failed = (error: Error) => {
      socket.off("connect", connected);
      reject(error);
    };
    socket.once("connect", connected);
    socket.once("error", failed);
  });

  let closing: Promise<void> | undefined;
  return {
    closed,
    send(message: BackendControl) {
      return new Promise<void>((resolve, reject) => {
        socket.write(encodeBackendControl(message), (error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    },
    close() {
      return (closing ??= (async () => {
        if (!socket.destroyed) {
          socket.end();
          try {
            await finished(socket, { readable: false });
          } finally {
            socket.destroy();
          }
        }
        const error = await closed;
        if (error) throw error;
      })());
    },
  };
}
