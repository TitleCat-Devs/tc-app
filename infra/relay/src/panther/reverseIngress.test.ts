import { expect, it } from "@effect/vitest";
import {
  PANTHER_REVERSE_CONTROL_PATH,
  PANTHER_REVERSE_REMOTE_HEADER,
  PANTHER_REVERSE_STREAM_PATH,
} from "@t3tools/contracts/relay";
import * as NodeEvents from "node:events";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The fixture drives real Node sockets and HTTP framing.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { createWebSocketStream, WebSocket, WebSocketServer } from "ws";

import { createPantherReverseIngress } from "./reverseIngress.ts";

const relayHost = "panther.example.test";
const environmentHost = `panther-${"1".repeat(32)}.${relayHost}`;
const connectorToken = "test-connector-credential";

function event<T = void>(target: NodeEvents.EventEmitter, name: string): Promise<T> {
  return new Promise((resolve, reject) => {
    function onEvent(value: T) {
      target.off("error", onError);
      resolve(value);
    }
    function onError(error: Error) {
      target.off(name, onEvent);
      reject(error);
    }
    target.once(name, onEvent);
    target.once("error", onError);
  });
}

async function listen(server: NodeHttp.Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await event(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
  return address.port;
}

async function fixture() {
  const ingress = createPantherReverseIngress({
    relayOrigin: `https://${relayHost}`,
    authorizeConnector: async (token) =>
      token === connectorToken ? { hostname: environmentHost, allocationId: "allocation" } : null,
  });
  const relay = NodeHttp.createServer((request, response) => {
    if (!ingress.handleRequest(request, response)) response.writeHead(404).end();
  });
  relay.on("upgrade", (request, socket, head) => {
    if (!ingress.handleUpgrade(request, socket, head)) socket.destroy();
  });
  const port = await listen(relay);
  const sockets = new Set<WebSocket>();
  function websocket(path: string, host: string, token?: string) {
    const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
      headers: { host, ...(token === undefined ? {} : { authorization: `Bearer ${token}` }) },
    });
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    return socket;
  }
  const host = NodeHttp.createServer((request, response) => {
    response.writeHead(200, {
      "x-upstream-host": request.headers.host ?? "missing",
      "x-upstream-proto": request.headers["x-forwarded-proto"] ?? "missing",
      "x-upstream-ip": request.headers["x-forwarded-for"] ?? "missing",
      "x-upstream-relay": request.headers[PANTHER_REVERSE_REMOTE_HEADER] ?? "missing",
      "x-upstream-original-url": request.headers["x-original-url"] ?? "missing",
      "x-upstream-hop": request.headers["x-hop"] ?? "missing",
    });
    request.pipe(response);
  });
  const hostWebsocket = new WebSocketServer({ noServer: true });
  host.on("upgrade", (request, socket, head) => {
    hostWebsocket.handleUpgrade(request, socket, head, (peer) => {
      peer.on("error", () => peer.terminate());
      peer.send("welcome");
      peer.on("message", (data) => peer.send(data.toString()));
    });
  });
  const hostPort = await listen(host);
  const control = websocket(PANTHER_REVERSE_CONTROL_PATH, relayHost, connectorToken);
  const opened = event(control, "open");
  return {
    ingress,
    port,
    websocket,
    async connectStream(connectorCredential = connectorToken) {
      const data = await event<Buffer>(control, "message");
      const message = JSON.parse(data.toString()) as {
        readonly type: string;
        readonly streamId: string;
      };
      expect(message.type).toBe("open");
      const path = `${PANTHER_REVERSE_STREAM_PATH}${message.streamId}`;
      if (connectorCredential !== connectorToken) {
        const rejected = websocket(path, relayHost, connectorCredential);
        await expect(event(rejected, "open")).rejects.toThrow("401");
      }
      const peer = websocket(path, relayHost, connectorToken);
      peer.once("open", () => {
        const stream = createWebSocketStream(peer);
        const socket = NodeNet.connect({ host: "127.0.0.1", port: hostPort });
        stream.on("error", () => socket.destroy());
        socket.on("error", () => stream.destroy());
        stream.pipe(socket);
        socket.pipe(stream);
      });
      await event(peer, "open");
      return path;
    },
    opened,
    close() {
      for (const socket of hostWebsocket.clients) socket.terminate();
      for (const socket of sockets) socket.terminate();
      hostWebsocket.close();
      ingress.close();
      host.close();
      relay.close();
    },
  };
}

it("binds a one-time stream to its connector and streams HTTP through the host", async ({
  onTestFinished,
}) => {
  const relay = await fixture();
  onTestFinished(relay.close);
  await relay.opened;
  const connecting = relay.connectStream("wrong-credential");
  const request = NodeHttp.request({
    host: "127.0.0.1",
    port: relay.port,
    method: "DELETE",
    path: "/echo",
    headers: {
      host: environmentHost,
      connection: "close, x-hop",
      "transfer-encoding": "chunked",
      "x-forwarded-proto": "http",
      "x-forwarded-for": "127.0.0.1, 198.51.100.40",
      [PANTHER_REVERSE_REMOTE_HEADER]: "0",
      "x-original-url": "/other",
      "x-hop": "remove",
    },
  });
  const receiving = event<NodeHttp.IncomingMessage>(request, "response");
  request.write("first");
  const response = await receiving;
  const first = await event<Buffer>(response, "data");
  expect(first.toString()).toBe("first");
  expect(response.headers).toMatchObject({
    "x-upstream-host": environmentHost,
    "x-upstream-proto": "https",
    "x-upstream-ip": "198.51.100.40",
    "x-upstream-relay": "1",
    "x-upstream-original-url": "missing",
    "x-upstream-hop": "missing",
  });
  const remaining = event<Buffer>(response, "data");
  const end = event(response, "end");
  request.end("last");
  expect((await remaining).toString()).toBe("last");
  await end;
  const replay = relay.websocket(await connecting, relayHost, connectorToken);
  await expect(event(replay, "open")).rejects.toThrow("401");
});

it("forwards a WebSocket handshake and disconnects the session on revocation", async ({
  onTestFinished,
}) => {
  const relay = await fixture();
  onTestFinished(relay.close);
  await relay.opened;
  const connecting = relay.connectStream();
  const browser = relay.websocket("/ws", environmentHost);
  expect((await event<Buffer>(browser, "message")).toString()).toBe("welcome");
  const response = event<Buffer>(browser, "message");
  relay.ingress.disconnect(environmentHost, "previous-allocation");
  browser.send("ping");
  expect((await response).toString()).toBe("ping");
  await connecting;
  const closed = event(browser, "close");
  relay.ingress.disconnect(environmentHost, "allocation");
  await closed;
  const offline = relay.websocket("/ws", environmentHost);
  await expect(event(offline, "open")).rejects.toThrow("502");
});
