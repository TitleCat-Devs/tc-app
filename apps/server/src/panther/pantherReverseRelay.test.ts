import {
  PANTHER_REVERSE_CONTROL_PATH,
  PANTHER_REVERSE_REMOTE_HEADER,
  PANTHER_REVERSE_STREAM_PATH,
} from "@t3tools/contracts/relay";
import * as NodeEvents from "node:events";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- exercise the real HTTP and upgrade bytes on loopback
import * as NodeHttp from "node:http";
import { expect, it } from "vite-plus/test";
import { type WebSocket, WebSocketServer } from "ws";
import { startPantherReverseRelay } from "./pantherReverseRelay.ts";

async function listen(server: NodeHttp.Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await NodeEvents.EventEmitter.once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a TCP listener");
  return address.port;
}

it("keeps the original request headers, flushes binary responses and closes streams on disconnect", async () => {
  const responseBody = Buffer.alloc(256 * 1024, 0xeb);
  const received = Promise.withResolvers<NodeHttp.IncomingMessage>();
  const upgradeClosed = Promise.withResolvers<void>();
  const local = NodeHttp.createServer((request, response) => {
    received.resolve(request);
    response.writeHead(200, { "content-length": responseBody.length });
    response.end(responseBody);
  });
  local.on("upgrade", (_request, socket) => {
    socket.once("close", upgradeClosed.resolve);
    socket.on("end", () => socket.destroy());
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
  });

  const control = Promise.withResolvers<WebSocket>();
  const streams = [Promise.withResolvers<WebSocket>(), Promise.withResolvers<WebSocket>()];
  const wsServer = new WebSocketServer({ noServer: true });
  const relay = NodeHttp.createServer();
  relay.on("upgrade", (request, socket, head) => {
    expect(request.headers.authorization).toBe("Bearer device-token");
    wsServer.handleUpgrade(request, socket, head, (ws) => {
      if (request.url === PANTHER_REVERSE_CONTROL_PATH) {
        control.resolve(ws);
      } else {
        expect(request.url?.startsWith(PANTHER_REVERSE_STREAM_PATH)).toBe(true);
        streams.shift()?.resolve(ws);
      }
    });
  });

  const localHttpPort = await listen(local);
  const relayPort = await listen(relay);
  const connector = startPantherReverseRelay({
    relayUrl: `http://127.0.0.1:${relayPort}`,
    localOrigin: { localHttpHost: "127.0.0.1", localHttpPort },
    connectorToken: "device-token",
    onReadinessChanged: () => undefined,
    onAuthorizationRejected: () => undefined,
  });
  try {
    const channel = await control.promise;
    const [httpStream, upgradeStream] = streams;
    if (!httpStream || !upgradeStream) throw new Error("Expected two streams");

    channel.send(
      JSON.stringify({ type: "open", streamId: "12345678-0000-4000-8000-0123456789ab" }),
    );
    const httpSocket = await httpStream.promise;
    const chunks: Buffer<ArrayBufferLike>[] = [];
    httpSocket.on("message", (chunk, binary) => {
      expect(binary).toBe(true);
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    });
    const responseClosed = NodeEvents.EventEmitter.once(httpSocket, "close");
    httpSocket.send(
      Buffer.from(
        [
          "GET /api/resource?filter=review HTTP/1.1",
          "Host: panther-environment.example.test",
          "X-Forwarded-Proto: https",
          `${PANTHER_REVERSE_REMOTE_HEADER}: 1`,
          "Connection: close",
          "",
          "",
        ].join("\r\n"),
      ),
    );
    const request = await received.promise;
    expect(request.url).toBe("/api/resource?filter=review");
    expect(request.headers).toMatchObject({
      host: "panther-environment.example.test",
      "x-forwarded-proto": "https",
      [PANTHER_REVERSE_REMOTE_HEADER]: "1",
    });
    await responseClosed;
    const response = Buffer.concat(chunks);
    expect(response.subarray(0, response.indexOf("\r\n")).toString()).toBe("HTTP/1.1 200 OK");
    expect(response.subarray(response.indexOf("\r\n\r\n") + 4).equals(responseBody)).toBe(true);

    channel.send(
      JSON.stringify({ type: "open", streamId: "12345678-0000-4000-8000-0123456789ac" }),
    );
    const upgraded = await upgradeStream.promise;
    const upgradedResponse = NodeEvents.EventEmitter.once(upgraded, "message");
    upgraded.send(
      Buffer.from(
        "GET /ws HTTP/1.1\r\nHost: panther-environment.example.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
      ),
    );
    const [upgradeResponse] = await upgradedResponse;
    expect(String(upgradeResponse)).toContain("101 Switching Protocols");
    channel.terminate();
    await upgradeClosed.promise;
  } finally {
    connector.stop();
    for (const ws of wsServer.clients) ws.terminate();
    wsServer.close();
    relay.close();
    local.close();
  }
});
