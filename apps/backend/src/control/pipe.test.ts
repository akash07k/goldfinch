import { describe, expect, it } from "bun:test";
import { rejects } from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { FrameDecoder } from "./frame";
import { connectControlPipe } from "./pipe";

describe.skipIf(process.platform !== "win32")("native control pipe", () => {
  it("writes framed controls over the dedicated pipe and closes", async () => {
    const path = `\\\\.\\pipe\\goldfinch-test-${crypto.randomUUID()}`;
    const server = createServer();
    const connected = Promise.withResolvers<Socket>();
    server.once("connection", (socket) => connected.resolve(socket));
    server.listen(path);
    await once(server, "listening");
    const channel = await connectControlPipe(path);
    const peer = await connected.promise;
    try {
      const received = (async () => {
        const decoder = new FrameDecoder();
        for await (const chunk of peer.iterator({ destroyOnReturn: false })) {
          const frames = decoder.push(chunk);
          if (frames.length) return new TextDecoder().decode(frames[0]);
        }
        throw new Error("Pipe closed before the control frame arrived");
      })();
      await channel.send({ type: "owner-held" });
      expect(await received).toBe('{"type":"owner-held"}');
      await channel.close();
    } finally {
      peer.destroy();
      server.close();
    }
  });

  it("reports a missing pipe", async () => {
    await rejects(connectControlPipe(`\\\\.\\pipe\\goldfinch-test-${crypto.randomUUID()}`));
  });

  it("observes a peer disconnect and rejects subsequent writes", async () => {
    const path = `\\\\.\\pipe\\goldfinch-test-${crypto.randomUUID()}`;
    const server = createServer();
    const connected = Promise.withResolvers<Socket>();
    server.once("connection", (socket) => connected.resolve(socket));
    server.listen(path);
    await once(server, "listening");
    const channel = await connectControlPipe(path);
    const peer = await connected.promise;
    try {
      peer.destroy();
      await channel.closed;
      await rejects(channel.send({ type: "owner-held" }));
    } finally {
      await channel.close();
      server.close();
    }
  });
});
