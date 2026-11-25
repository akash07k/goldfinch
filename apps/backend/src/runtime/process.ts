import type { Readable } from "node:stream";
import { connectControlPipe } from "../control/pipe";
import { holdSessionOwner } from "../control/session-owner";
import { runOwnedBackend } from "./owned";
import { startBackendRuntime } from "./startup";

export async function runBackendProcess(ownerName: string, pipePath: string, input: Readable) {
  const channel = await connectControlPipe(pipePath);
  let stopping = false;
  let disconnect: Error | undefined;
  let failure: unknown;
  const monitored = channel.closed.then((error) => {
    if (!stopping) {
      disconnect = new Error("Native control pipe disconnected", { cause: error });
      input.destroy();
    }
  });

  try {
    let owner: ReturnType<typeof holdSessionOwner>;
    try {
      owner = holdSessionOwner(ownerName);
    } catch (error) {
      try {
        await channel.send({
          type: "startup-failure",
          kind: "control",
          message: "Cannot hold the Windows session owner.",
        });
      } catch (sendError) {
        throw new AggregateError([error, sendError], "Cannot report session ownership failure");
      }
      throw error;
    }
    await runOwnedBackend({
      input,
      holdOwner: () => owner,
      send: (message) => channel.send(message),
      start: startBackendRuntime,
    });
  } catch (error) {
    failure = error;
  } finally {
    stopping = true;
    try {
      await channel.close();
    } catch (error) {
      failure = failure ? new AggregateError([failure, error], "Backend shutdown failed") : error;
    }
    await monitored;
  }
  if (disconnect && failure) {
    throw new AggregateError([disconnect, failure], "Backend control and shutdown failed");
  }
  if (disconnect) throw disconnect;
  if (failure !== undefined) throw failure;
}
