import {
  PANTHER_REVERSE_CONTROL_PATH,
  PANTHER_REVERSE_STREAM_PATH,
  type RelayManagedEndpointOrigin,
} from "@t3tools/contracts/relay";
import * as NodeNet from "node:net";
import WebSocket, { createWebSocketStream } from "ws";

const MAX_ACTIVE_STREAMS = 32;
const MIN_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 60_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const STREAM_ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;

export interface PantherReverseRelayOrigin {
  readonly relayUrl: string;
  readonly localOrigin: RelayManagedEndpointOrigin;
}

function readStreamId(data: Buffer<ArrayBufferLike>): string | undefined {
  try {
    const message: unknown = JSON.parse(data.toString("utf8"));
    if (
      message !== null &&
      typeof message === "object" &&
      "type" in message &&
      message.type === "open" &&
      "streamId" in message &&
      typeof message.streamId === "string" &&
      message.streamId.length === 36 &&
      STREAM_ID.test(message.streamId)
    ) {
      return message.streamId;
    }
  } catch {
    // Ignore malformed control messages without logging remote input.
  }
  return undefined;
}

export function startPantherReverseRelay(
  input: PantherReverseRelayOrigin & {
    readonly connectorToken: string;
    readonly onReadinessChanged: (connected: boolean) => void;
    readonly onAuthorizationRejected: () => void;
  },
) {
  const relayUrl = new URL(input.relayUrl);
  const allowTestLoopback =
    process.env.NODE_ENV === "test" &&
    relayUrl.protocol === "http:" &&
    ["127.0.0.1", "[::1]"].includes(relayUrl.hostname);
  if (
    relayUrl.origin !== input.relayUrl ||
    (relayUrl.protocol !== "https:" && !allowTestLoopback) ||
    input.connectorToken.length > 2048 ||
    !/^[\w.~+/-]+=*$/u.test(input.connectorToken) ||
    /\s/u.test(input.connectorToken)
  ) {
    throw new Error("Invalid Panther relay configuration");
  }
  const localHost = input.localOrigin.localHttpHost.replace(/^\[(.*)\]$/u, "$1");
  const localPort = input.localOrigin.localHttpPort;
  if (
    (localHost !== "127.0.0.1" && localHost !== "::1") ||
    !Number.isInteger(localPort) ||
    localPort < 1 ||
    localPort > 65_535
  ) {
    throw new Error("Panther relay must target the local server listener");
  }
  const wsOrigin = new URL(relayUrl);
  wsOrigin.protocol = allowTestLoopback ? "ws:" : "wss:";
  const openSocket = (path: string, maxPayload: number) =>
    new WebSocket(new URL(path, wsOrigin), {
      headers: { Authorization: `Bearer ${input.connectorToken}` },
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      maxPayload,
      followRedirects: false,
      perMessageDeflate: false,
    });

  const activeStreams = new Map<string, () => void>();
  let stopped = false;
  let connected = false;
  let control: WebSocket | undefined;
  let reconnectTimer: NodeJS.Timeout | undefined;
  let delayMs = MIN_RECONNECT_DELAY_MS;

  const setConnected = (value: boolean) => {
    if (connected === value) return;
    connected = value;
    input.onReadinessChanged(value);
  };

  const openStream = (streamId: string) => {
    if (activeStreams.has(streamId) || activeStreams.size >= MAX_ACTIVE_STREAMS) return;
    const ws = openSocket(`${PANTHER_REVERSE_STREAM_PATH}${streamId}`, 1024 * 1024);
    const cleanup = () => {
      if (activeStreams.get(streamId) === cleanup) activeStreams.delete(streamId);
      closeLocal?.();
      ws.terminate();
    };
    let closeLocal: (() => void) | undefined;
    activeStreams.set(streamId, cleanup);
    ws.on("error", cleanup);
    ws.once("close", () => {
      if (activeStreams.get(streamId) === cleanup) activeStreams.delete(streamId);
    });
    ws.once("open", () => {
      if (activeStreams.get(streamId) !== cleanup) return;
      const local = NodeNet.createConnection({ host: localHost, port: localPort });
      const stream = createWebSocketStream(ws);
      closeLocal = () => {
        local.destroy();
        stream.destroy();
      };
      stream.on("error", () => local.destroy());
      stream.once("close", () => local.destroy());
      local.on("error", () => stream.destroy());
      local.once("close", () => {
        // A normal TCP FIN ends the WebSocket after flushing the response in `pipe`.
        if (!local.readableEnded) stream.destroy();
      });
      local.pipe(stream);
      stream.pipe(local);
    });
  };

  const closeStreams = () => {
    for (const cleanup of activeStreams.values()) cleanup();
  };

  const connect = () => {
    const ws = openSocket(PANTHER_REVERSE_CONTROL_PATH, 1_024);
    control = ws;
    let heartbeat: NodeJS.Timeout | undefined;
    let alive = false;
    ws.on("unexpected-response", (_request, response) => {
      if (!stopped && (response.statusCode === 401 || response.statusCode === 403)) {
        input.onAuthorizationRejected();
      }
      ws.terminate();
    });
    ws.on("error", () => ws.terminate());
    ws.on("pong", () => {
      alive = true;
      delayMs = MIN_RECONNECT_DELAY_MS;
    });
    ws.once("open", () => {
      if (stopped) return;
      setConnected(true);
      alive = true;
      // oxlint-disable-next-line effecttsgo/global-timers -- the Node WebSocket adapter owns this unreferenced connection timer
      heartbeat = setInterval(() => {
        if (!alive) {
          ws.terminate();
          return;
        }
        alive = false;
        ws.ping();
      }, HEARTBEAT_INTERVAL_MS).unref();
    });
    ws.on("message", (data, binary) => {
      if (stopped || binary || !Buffer.isBuffer(data)) return;
      const streamId = readStreamId(data);
      if (streamId !== undefined) openStream(streamId);
    });
    ws.once("close", () => {
      if (heartbeat !== undefined) clearInterval(heartbeat);
      closeStreams();
      setConnected(false);
      control = undefined;
      if (stopped) return;
      const reconnectDelay = Math.min(
        // oxlint-disable-next-line effecttsgo/global-random -- jitter for the Node WebSocket adapter's reconnect timer
        delayMs + (Math.random() * delayMs) / 2,
        MAX_RECONNECT_DELAY_MS,
      );
      delayMs = Math.min(delayMs * 2, MAX_RECONNECT_DELAY_MS);
      // oxlint-disable-next-line effecttsgo/global-timers -- reconnect lives at the Node WebSocket boundary
      reconnectTimer = setTimeout(connect, reconnectDelay).unref();
    });
  };

  connect();
  return {
    get connected() {
      return connected;
    },
    stop: () => {
      stopped = true;
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
      control?.terminate();
      closeStreams();
      setConnected(false);
    },
  };
}
