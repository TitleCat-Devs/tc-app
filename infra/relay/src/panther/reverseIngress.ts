// oxlint-disable effecttsgo/global-timers -- Bound Node protocol events independently of the relay API runtime.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous credential checks run inside Node's upgrade event.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- ClientRequest parses HTTP over the connector stream.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node and ws share these duplex streams.
import type * as NodeStream from "node:stream";
import {
  isPantherManagedHostname,
  PANTHER_REVERSE_CONTROL_PATH,
  PANTHER_REVERSE_REMOTE_HEADER,
  PANTHER_REVERSE_STREAM_PATH,
} from "@t3tools/contracts/relay";
import { createWebSocketStream, WebSocket, WebSocketServer } from "ws";

const REVERSE_PREFIX = "/api/panther/reverse/";
const STREAM_ID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
const STREAM_TIMEOUT = 10_000;
const AUTH_TIMEOUT = 5_000;
const RESPONSE_TIMEOUT = 60_000;
const HEARTBEAT_INTERVAL = 20_000;
const MAX_CONNECTIONS = 2_048;
const MAX_STREAMS = 2_048;
const MAX_STREAMS_PER_HOST = 32;
const MAX_PENDING_AUTHORIZATIONS = 128;
const MAX_STREAM_FRAME_BYTES = 1024 * 1024;

const HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

interface ConnectorIdentity {
  readonly hostname: string;
  readonly allocationId: string;
}

interface Connector extends ConnectorIdentity {
  readonly control: WebSocket;
  readonly credentialDigest: Buffer;
  readonly routes: Set<() => void>;
}

interface PendingStream {
  readonly connector: Connector;
  readonly accept: (socket: WebSocket) => void;
}

function connectionHeaders(headers: NodeHttp.IncomingHttpHeaders): Set<string> {
  return new Set(headers.connection?.split(",").map((token) => token.trim().toLowerCase()));
}

function relayHeaders(headers: NodeHttp.IncomingHttpHeaders): NodeHttp.OutgoingHttpHeaders {
  const connection = connectionHeaders(headers);
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) => value !== undefined && !HOP_HEADERS.has(name) && !connection.has(name),
    ),
  );
}

function sendError(response: NodeHttp.ServerResponse, status: number): void {
  if (response.destroyed || response.writableEnded) return;
  if (response.headersSent) {
    response.destroy();
  } else {
    response.writeHead(status, { "cache-control": "no-store", "content-length": "0" }).end();
  }
}

function writeSocketResponse(
  socket: NodeStream.Duplex,
  status: number,
  headers: NodeHttp.OutgoingHttpHeaders,
): void {
  const statusLine = `HTTP/1.1 ${status} ${NodeHttp.STATUS_CODES[status] ?? "Unknown"}`;
  const lines = Object.entries(headers).flatMap(([name, value]) =>
    value === undefined ? [] : [value].flat().map((entry) => `${name}: ${entry}`),
  );
  socket.write([statusLine, ...lines, "", ""].join("\r\n"), "latin1");
}

function rejectSocket(socket: NodeStream.Duplex, status: number): void {
  if (!socket.writable) return;
  writeSocketResponse(socket, status, {
    connection: "close",
    "cache-control": "no-store",
    "content-length": "0",
  });
  socket.end();
}

function bearerToken(request: NodeHttp.IncomingMessage): string | undefined {
  return /^Bearer ([!-~]{1,2048})$/i.exec(request.headers.authorization ?? "")?.[1];
}

function credentialDigest(token: string): Buffer {
  return NodeCrypto.createHash("sha256").update(token).digest();
}

function validRequestTarget(url: string | undefined): url is string {
  return url !== undefined && url.startsWith("/") && !url.startsWith("//") && !url.includes("\\");
}

function websocketUpgrade(request: NodeHttp.IncomingMessage): boolean {
  return (
    request.method === "GET" &&
    request.headers.upgrade?.toLowerCase() === "websocket" &&
    connectionHeaders(request.headers).has("upgrade")
  );
}

export function createPantherReverseIngress(options: {
  readonly relayOrigin: string;
  readonly authorizeConnector: (token: string) => Promise<ConnectorIdentity | null>;
}): {
  handleRequest(request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse): boolean;
  handleUpgrade(
    request: NodeHttp.IncomingMessage,
    socket: NodeStream.Duplex,
    head: Buffer,
  ): boolean;
  disconnect(hostname: string, allocationId: string): void;
  close(): void;
} {
  const origin = new URL(options.relayOrigin);
  const scheme = origin.protocol === "https:" ? "https" : "http";
  const authoritySuffix = origin.port ? `:${origin.port}` : "";
  const connectors = new Map<string, Connector>();
  const pending = new Map<string, PendingStream>();
  const peers = new Map<WebSocket, boolean>();
  const controlServer = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: 1_024,
  });
  const streamServer = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    perMessageDeflate: false,
    maxPayload: MAX_STREAM_FRAME_BYTES,
  });
  const authorizing = new Set<NodeStream.Duplex>();
  let activeStreams = 0;
  let revocationEpoch = 0;
  let closed = false;

  function environmentHost(host: string | undefined): string | undefined {
    if (!host) return undefined;
    const authority = host.toLowerCase();
    if (authoritySuffix && !authority.endsWith(authoritySuffix)) return undefined;
    const hostname = authority.slice(0, authority.length - authoritySuffix.length);
    return isPantherManagedHostname(hostname, origin.hostname) ? hostname : undefined;
  }

  function watchPeer(peer: WebSocket): void {
    peers.set(peer, true);
    peer.on("pong", () => peers.set(peer, true));
    peer.on("error", () => peer.terminate());
    peer.once("close", () => peers.delete(peer));
  }

  function stopConnector(connector: Connector): void {
    if (connectors.get(connector.hostname) === connector) connectors.delete(connector.hostname);
    for (const stop of connector.routes) stop();
    connector.control.terminate();
  }

  const heartbeat = setInterval(() => {
    for (const [peer, alive] of peers) {
      if (!alive) {
        peer.terminate();
      } else {
        peers.set(peer, false);
        peer.ping();
      }
    }
  }, HEARTBEAT_INTERVAL);
  heartbeat.unref();

  function registerConnector(identity: ConnectorIdentity, token: string, control: WebSocket): void {
    const previous = connectors.get(identity.hostname);
    if (previous) stopConnector(previous);
    const connector: Connector = {
      ...identity,
      control,
      credentialDigest: credentialDigest(token),
      routes: new Set(),
    };
    connectors.set(identity.hostname, connector);
    watchPeer(control);
    control.on("message", () => stopConnector(connector));
    // Account unlink can happen without a synchronous disconnect from this process.
    let verifying = false;
    let validationTimeout: ReturnType<typeof setTimeout> | undefined;
    const checkIdentity = setInterval(() => {
      if (verifying) return;
      verifying = true;
      validationTimeout = setTimeout(() => stopConnector(connector), AUTH_TIMEOUT);
      void Promise.resolve()
        .then(() => options.authorizeConnector(token))
        .then((current) => {
          if (
            current?.hostname !== connector.hostname ||
            current.allocationId !== connector.allocationId
          ) {
            stopConnector(connector);
          }
        })
        .catch(() => stopConnector(connector))
        .finally(() => {
          clearTimeout(validationTimeout);
          verifying = false;
        });
    }, HEARTBEAT_INTERVAL);
    checkIdentity.unref();
    control.once("close", () => {
      clearInterval(checkIdentity);
      clearTimeout(validationTimeout);
      stopConnector(connector);
    });
  }

  function authorizeUpgrade(
    request: NodeHttp.IncomingMessage,
    socket: NodeStream.Duplex,
    head: Buffer,
    token: string,
  ): void {
    if (authorizing.size >= MAX_PENDING_AUTHORIZATIONS) {
      rejectSocket(socket, 503);
      return;
    }
    authorizing.add(socket);
    const startEpoch = revocationEpoch;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      rejectSocket(socket, 503);
    }, AUTH_TIMEOUT);
    socket.once("close", () => clearTimeout(timer));
    void Promise.resolve()
      .then(() => options.authorizeConnector(token))
      .then((identity) => {
        if (timedOut || socket.destroyed || !socket.writable) return;
        if (closed || startEpoch !== revocationEpoch) {
          rejectSocket(socket, 503);
          return;
        }
        if (
          !identity ||
          environmentHost(`${identity.hostname}${authoritySuffix}`) !== identity.hostname
        ) {
          rejectSocket(socket, 401);
          return;
        }
        if (connectors.size >= MAX_CONNECTIONS && !connectors.has(identity.hostname)) {
          rejectSocket(socket, 503);
          return;
        }
        controlServer.handleUpgrade(request, socket, head, (control) => {
          registerConnector(identity, token, control);
        });
      })
      .catch(() => {
        if (!timedOut) rejectSocket(socket, 503);
      })
      .finally(() => {
        clearTimeout(timer);
        authorizing.delete(socket);
      });
  }

  function acceptStream(
    request: NodeHttp.IncomingMessage,
    socket: NodeStream.Duplex,
    head: Buffer,
    streamId: string,
    token: string,
  ): void {
    const route = pending.get(streamId);
    if (
      !route ||
      connectors.get(route.connector.hostname) !== route.connector ||
      !NodeCrypto.timingSafeEqual(route.connector.credentialDigest, credentialDigest(token))
    ) {
      rejectSocket(socket, 401);
      return;
    }
    streamServer.handleUpgrade(request, socket, head, (peer) => route.accept(peer));
  }

  function openStream(
    connector: Connector | undefined,
    client: NodeHttp.ServerResponse | NodeStream.Duplex,
    onConnect: (stream: NodeStream.Duplex) => void,
    onFailure: (status: number) => void,
  ): void {
    if (!connector || connector.control.readyState !== WebSocket.OPEN) {
      onFailure(502);
      return;
    }
    if (connector.routes.size >= MAX_STREAMS_PER_HOST || activeStreams >= MAX_STREAMS) {
      onFailure(503);
      return;
    }
    const streamId = NodeCrypto.randomUUID();
    activeStreams += 1;
    let peer: WebSocket | undefined;
    let stopped = false;
    const timer = setTimeout(() => stop(), STREAM_TIMEOUT);
    function release() {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      pending.delete(streamId);
      connector?.routes.delete(stop);
      client.off("close", release);
      activeStreams -= 1;
      peer?.terminate();
    }
    function stop() {
      release();
      if (!peer) onFailure(502);
    }
    connector.routes.add(stop);
    client.once("close", release);
    pending.set(streamId, {
      connector,
      accept(socket) {
        pending.delete(streamId);
        clearTimeout(timer);
        peer = socket;
        watchPeer(socket);
        socket.once("close", release);
        onConnect(createWebSocketStream(socket));
      },
    });
    connector.control.send(JSON.stringify({ type: "open", streamId }), (error) => {
      if (error && !stopped) stop();
    });
  }

  function requestHeaders(
    request: NodeHttp.IncomingMessage,
    hostname: string,
    upgrade: boolean,
  ): NodeHttp.OutgoingHttpHeaders {
    const headers = relayHeaders(request.headers);
    for (const name of Object.keys(headers)) {
      if (
        name.startsWith("forwarded") ||
        name.startsWith("x-forwarded-") ||
        name.startsWith("cf-") ||
        name === "x-real-ip" ||
        name === "x-original-host" ||
        name === "x-original-url" ||
        name === "x-rewrite-url" ||
        name === "x-amzn-trace-id"
      ) {
        delete headers[name];
      }
    }
    // ALB's append mode puts the observed address last. Discard the caller's prefix.
    const clientIp = request.headers["x-forwarded-for"]?.toString().split(",").at(-1)?.trim();
    if (clientIp && NodeNet.isIP(clientIp)) headers["x-forwarded-for"] = clientIp;
    headers.host = `${hostname}${authoritySuffix}`;
    headers["x-forwarded-proto"] = scheme;
    headers[PANTHER_REVERSE_REMOTE_HEADER] = "1";
    headers.connection = upgrade ? "Upgrade" : "close";
    delete headers.expect;
    if (upgrade) {
      headers.upgrade = "websocket";
    } else if (request.headers["transfer-encoding"] !== undefined) {
      headers["transfer-encoding"] = "chunked";
    } else if (request.headers["content-length"] !== undefined) {
      headers["content-length"] = request.headers["content-length"];
    }
    return headers;
  }

  function proxyRequest(
    request: NodeHttp.IncomingMessage,
    path: string,
    hostname: string,
    stream: NodeStream.Duplex,
    upgrade: boolean,
    onError: () => void,
  ): NodeHttp.ClientRequest {
    const proxy = NodeHttp.request({
      method: request.method,
      path,
      headers: requestHeaders(request, hostname, upgrade),
      createConnection: () => stream,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answered = false;
    proxy.once("finish", () => {
      if (!answered) {
        timer = setTimeout(
          () => proxy.destroy(new Error("Panther host response timed out")),
          RESPONSE_TIMEOUT,
        );
      }
    });
    const done = () => {
      answered = true;
      clearTimeout(timer);
    };
    proxy.once("response", done);
    proxy.once("upgrade", done);
    proxy.once("error", onError);
    proxy.once("close", done);
    return proxy;
  }

  function handleRequest(
    request: NodeHttp.IncomingMessage,
    response: NodeHttp.ServerResponse,
  ): boolean {
    const hostname = environmentHost(request.headers.host);
    if (!hostname) {
      if (
        request.headers.host?.toLowerCase() !== origin.host ||
        !request.url?.startsWith(REVERSE_PREFIX)
      ) {
        return false;
      }
      sendError(response, 404);
      return true;
    }
    const path = request.url;
    const transferEncoding = request.headers["transfer-encoding"]?.toLowerCase();
    if (
      !validRequestTarget(path) ||
      path.startsWith(REVERSE_PREFIX) ||
      (transferEncoding !== undefined && transferEncoding !== "chunked")
    ) {
      sendError(response, 400);
      return true;
    }
    openStream(
      connectors.get(hostname),
      response,
      (stream) => {
        const proxy = proxyRequest(request, path, hostname, stream, false, () =>
          sendError(response, 502),
        );
        response.once("close", () => proxy.destroy());
        request.once("error", () => proxy.destroy());
        proxy.once("response", (upstream) => {
          upstream.once("error", () => sendError(response, 502));
          response.writeHead(upstream.statusCode ?? 502, relayHeaders(upstream.headers));
          response.flushHeaders();
          upstream.pipe(response);
        });
        request.pipe(proxy);
      },
      (status) => sendError(response, status),
    );
    return true;
  }

  function handleUpgrade(
    request: NodeHttp.IncomingMessage,
    socket: NodeStream.Duplex,
    head: Buffer,
  ): boolean {
    const path = request.url;
    const hostname = environmentHost(request.headers.host);
    if (!hostname) {
      if (
        request.headers.host?.toLowerCase() !== origin.host ||
        !path?.startsWith(REVERSE_PREFIX)
      ) {
        return false;
      }
      socket.on("error", () => socket.destroy());
      const token = bearerToken(request);
      if (!token || closed || !websocketUpgrade(request)) {
        rejectSocket(socket, 401);
      } else if (path === PANTHER_REVERSE_CONTROL_PATH) {
        authorizeUpgrade(request, socket, head, token);
      } else if (
        path.startsWith(PANTHER_REVERSE_STREAM_PATH) &&
        STREAM_ID.test(path.slice(PANTHER_REVERSE_STREAM_PATH.length))
      ) {
        acceptStream(request, socket, head, path.slice(PANTHER_REVERSE_STREAM_PATH.length), token);
      } else {
        rejectSocket(socket, 404);
      }
      return true;
    }
    socket.on("error", () => socket.destroy());
    if (
      !validRequestTarget(path) ||
      path.startsWith(REVERSE_PREFIX) ||
      !websocketUpgrade(request) ||
      request.headers["transfer-encoding"] !== undefined ||
      Number(request.headers["content-length"] ?? 0) !== 0
    ) {
      rejectSocket(socket, 400);
      return true;
    }
    socket.pause();
    const fail = (status: number) => rejectSocket(socket, status);
    openStream(
      connectors.get(hostname),
      socket,
      (stream) => {
        const proxy = proxyRequest(request, path, hostname, stream, true, () => fail(502));
        socket.once("close", () => proxy.destroy());
        proxy.once("response", (upstream) => {
          upstream.once("error", () => socket.destroy());
          writeSocketResponse(socket, upstream.statusCode ?? 502, {
            ...relayHeaders(upstream.headers),
            connection: "close",
          });
          upstream.pipe(socket);
        });
        proxy.once("upgrade", (upstream, upgraded, upstreamHead) => {
          if (
            upstream.statusCode !== 101 ||
            upstream.headers.upgrade?.toLowerCase() !== "websocket"
          ) {
            upgraded.destroy();
            fail(502);
            return;
          }
          upgraded.once("error", () => socket.destroy());
          upgraded.once("close", () => socket.destroy());
          writeSocketResponse(socket, 101, {
            ...relayHeaders(upstream.headers),
            connection: "Upgrade",
            upgrade: "websocket",
          });
          if (upstreamHead.length > 0) socket.write(upstreamHead);
          if (head.length > 0) upgraded.write(head);
          upgraded.pipe(socket);
          socket.pipe(upgraded);
        });
        proxy.end();
      },
      fail,
    );
    return true;
  }

  return {
    handleRequest,
    handleUpgrade,
    disconnect(hostname, allocationId) {
      revocationEpoch += 1;
      const connector = connectors.get(hostname);
      if (connector?.allocationId === allocationId) stopConnector(connector);
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      for (const socket of authorizing) socket.destroy();
      for (const connector of connectors.values()) stopConnector(connector);
      controlServer.close();
      streamServer.close();
    },
  };
}
