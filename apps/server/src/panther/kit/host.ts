import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer requires a native HTTP server factory.
import * as NodeHttp from "node:http";

import * as ServerConfig from "../../config.ts";
import { guardHttpResponseWriteErrors } from "../../httpResponseErrorGuard.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerRuntimeStartup from "../../serverRuntimeStartup.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { decodeRequest, isKitProviderReady } from "./protocol.ts";
import { activeKitRequest, handleKitRequest } from "./turns.ts";

const maxBytes = 4 * 1024 * 1024;
const reject = (status: number) => HttpServerResponse.empty({ status });
const kitSocket = HostProcess.Environment.pipe(Effect.map((env) => env.PANTHER_KIT_SOCKET));

const providersReady = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const { providerInstances } = yield* settings.getSettings;
  const instances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const configured = (yield* instances.listInstances).filter(
    (entry) =>
      entry.enabled &&
      Object.hasOwn(providerInstances, entry.instanceId) &&
      (entry.driverKind === "codex" ||
        entry.driverKind === "claudeAgent" ||
        entry.driverKind === "antigravity"),
  );
  for (const entry of configured) {
    if (yield* entry.snapshot.isAwaitingFirstCheck ?? Effect.succeed(false)) return false;
  }
  const providers = yield* registry.getProviders;
  return configured.some((entry) =>
    providers.some(
      (provider) => provider.instanceId === entry.instanceId && isKitProviderReady(provider),
    ),
  );
});

export const outsideKit = <E, R>(background: Layer.Layer<never, E, R>) =>
  Layer.unwrap(kitSocket.pipe(Effect.map((socket) => (socket ? Layer.empty : background))));

class InvalidKitHost extends Schema.TaggedError<InvalidKitHost>()("InvalidKitHost", {}) {
  override get message() {
    return "Kit requires an isolated loopback server, a project ID and a private socket directory.";
  }
}

// The Kit OS account owns this socket. No route is registered on T3's network or relay listeners.
const listen = Effect.gen(function* () {
  const socket = yield* kitSocket;
  if (!socket) return;

  const env = yield* HostProcess.Environment;
  const project = env.PANTHER_KIT_PROJECT_ID?.trim();
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const uid = yield* HostProcess.UserId;
  if (
    !project ||
    config.host !== "127.0.0.1" ||
    config.tailscaleServeEnabled ||
    uid === undefined ||
    !path.isAbsolute(socket) ||
    Buffer.byteLength(socket) > 103
  ) {
    return yield* new InvalidKitHost();
  }
  const parent = yield* fs.lstat(path.dirname(socket));
  if (
    parent.type !== "Directory" ||
    !Option.contains(parent.uid, uid) ||
    (parent.mode & 0o777) !== 0o700
  ) {
    return yield* new InvalidKitHost();
  }

  const projectId = ProjectId.make(project);
  const locks = yield* KeyedLock.make<string>();
  const startup = yield* ServerRuntimeStartup.ServerRuntimeStartup;
  const host = yield* NodeHttpServer.make(
    () => guardHttpResponseWriteErrors(NodeHttp.createServer({ requestTimeout: 15_000 })),
    { path: socket },
  );
  yield* fs.chmod(socket, 0o600);
  yield* host.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (request.url !== "/kit") return reject(404);
      if (request.method !== "POST") return reject(405);
      if (request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
        return reject(415);
      }
      if (Number(request.headers["content-length"]) > maxBytes) return reject(413);
      const decoded = yield* request.json.pipe(
        Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
        Effect.map(decodeRequest),
        Effect.orElseSucceed(() => Option.none()),
      );
      if (Option.isNone(decoded)) return reject(400);
      const input = decoded.value;
      yield* startup.awaitCommandReady;
      if (input.op === "readiness") {
        return HttpServerResponse.jsonUnsafe({
          threadId: input.threadId,
          requestId: input.requestId,
          status: (yield* providersReady) ? "ready" : "starting",
        });
      }
      // On a lost acknowledgement the next status read must observe the committed command.
      return yield* locks.withLock(
        input.threadId,
        Effect.gen(function* () {
          if (input.op === "authorize") {
            const active = yield* activeKitRequest(projectId, input.threadId);
            return active ? HttpServerResponse.jsonUnsafe(active) : reject(403);
          }
          return HttpServerResponse.jsonUnsafe(yield* handleKitRequest(projectId, input));
        }),
      );
    }).pipe(Effect.orElseSucceed(() => reject(503))),
  );
});

export const layer = Layer.effectDiscard(listen).pipe(
  Layer.provide(CommandReceiptStore.layerFromApplicationReceipts),
);
