// oxlint-disable-next-line effecttsgo/node-builtin-import -- Validate the configured Ed25519 key pair before serving.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Dispatch native requests and upgrades to the reverse ingress.
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import { SendError } from "@alchemy.run/cloudflare/Queues";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as PgClient from "@effect/sql-pg/PgClient";
import { RelayApi } from "@t3tools/contracts/relay";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import * as ByteSize from "effect/ByteSize";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Unify from "effect/Unify";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Headers from "effect/http/Headers";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiScalar from "effect/http-api/HttpApiScalar";

import * as RelayConfiguration from "../Config.ts";
import * as AccountDeletion from "../accounts/AccountDeletion.ts";
import * as AccountEmails from "../accounts/AccountEmails.ts";
import * as AgentActivityPublisher from "../agentActivity/AgentActivityPublisher.ts";
import * as AgentActivityRows from "../agentActivity/AgentActivityRows.ts";
import * as ApnsClient from "../agentActivity/ApnsClient.ts";
import * as ApnsDeliveries from "../agentActivity/ApnsDeliveries.ts";
import * as ApnsDeliveryQueue from "../agentActivity/ApnsDeliveryQueue.ts";
import * as ApnsProviderTokens from "../agentActivity/ApnsProviderTokens.ts";
import * as DeliveryAttempts from "../agentActivity/DeliveryAttempts.ts";
import * as Devices from "../agentActivity/Devices.ts";
import * as FcmClient from "../agentActivity/FcmClient.ts";
import * as FcmDeliveries from "../agentActivity/FcmDeliveries.ts";
import * as FcmDeliveryQueueSender from "../agentActivity/FcmDeliveryQueueSender.ts";
import * as LiveActivities from "../agentActivity/LiveActivities.ts";
import * as MobileRegistrations from "../agentActivity/MobileRegistrations.ts";
import * as CloudMintSigner from "../auth/CloudMintSigner.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentConnector from "../environments/EnvironmentConnector.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as EnvironmentLinker from "../environments/EnvironmentLinker.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as EnvironmentPublishSignatures from "../environments/EnvironmentPublishSignatures.ts";
import * as HostRequests from "../environments/HostRequests.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import * as HeldHooks from "../hooks/HeldHooks.ts";
import * as HookForwarder from "../hooks/HookForwarder.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import * as RelayHttpApi from "../http/Api.ts";
import * as MobileTelemetry from "../mobileTelemetry/MobileTelemetry.ts";
import * as T3ChatAccounts from "../t3chat/T3ChatAccounts.ts";
import * as TitleCatConnectIdentity from "./TitleCatConnectIdentity.ts";
import * as AwsManagedEndpoint from "./awsManagedEndpoint.ts";
import { createPantherReverseIngress } from "./reverseIngress.ts";

class AwsRelayStartupError extends Schema.TaggedError<AwsRelayStartupError>()(
  "AwsRelayStartupError",
  {
    stage: Schema.Literals(["issuer", "signing keys", "database settings", "listen"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

const readConfig = Effect.fn("PantherAwsRelay.readConfig")(function* () {
  const config = yield* Config.all({
    relayIssuer: Config.NonEmptyString("RELAY_ISSUER"),
    titleCatConnectPublicJwk: Config.schema(
      TitleCatConnectIdentity.PublicJwkConfig,
      "PANTHER_TITLECAT_CONNECT_PUBLIC_JWK",
    ),
    cloudMintPrivateKey: Config.Redacted("RELAY_CLOUD_MINT_PRIVATE_KEY"),
    cloudMintPublicKey: Config.NonEmptyString("RELAY_CLOUD_MINT_PUBLIC_KEY"),
    databaseUrl: Config.Redacted("RELAY_POSTGRES_URL"),
    databaseCaFile: Config.option(Config.NonEmptyString("RELAY_POSTGRES_CA_FILE")),
    port: Config.schema(
      Schema.NumberFromString.check(
        Schema.isInt(),
        Schema.isBetween({ minimum: 1, maximum: 65535 }),
      ),
      "PORT",
    ).pipe(Config.withDefault(8080)),
    host: Config.NonEmptyString("HOST").pipe(Config.withDefault("0.0.0.0")),
  });
  const issuer = yield* Effect.try({
    try: () => {
      const url = new URL(config.relayIssuer);
      if (
        url.protocol !== "https:" ||
        (config.relayIssuer !== url.origin && config.relayIssuer !== `${url.origin}/`)
      ) {
        throw new Error("RELAY_ISSUER must be a canonical HTTPS origin");
      }
      return url;
    },
    catch: () => new AwsRelayStartupError({ stage: "issuer" }),
  });
  yield* Effect.try({
    try: () => {
      const privateKey = NodeCrypto.createPrivateKey(
        Redacted.value(config.cloudMintPrivateKey).replaceAll("\\n", "\n"),
      );
      const publicKey = NodeCrypto.createPublicKey(
        config.cloudMintPublicKey.replaceAll("\\n", "\n"),
      );
      if (
        privateKey.asymmetricKeyType !== "ed25519" ||
        !publicKey.equals(NodeCrypto.createPublicKey(privateKey))
      ) {
        throw new Error("Relay requires a matching Ed25519 key pair");
      }
      NodeCrypto.createPublicKey({ format: "jwk", key: config.titleCatConnectPublicJwk });
    },
    catch: () => new AwsRelayStartupError({ stage: "signing keys" }),
  });
  const database = yield* Effect.try({
    try: () => {
      const url = new URL(Redacted.value(config.databaseUrl));
      if ((url.protocol !== "postgres:" && url.protocol !== "postgresql:") || !url.hostname) {
        throw new Error("RELAY_POSTGRES_URL must be a PostgreSQL connection URL");
      }
      return url;
    },
    catch: () => new AwsRelayStartupError({ stage: "database settings" }),
  });
  const caFile = Option.getOrUndefined(config.databaseCaFile);
  if (!caFile && !["127.0.0.1", "[::1]"].includes(database.hostname)) {
    return yield* new AwsRelayStartupError({ stage: "database settings" });
  }
  const filesystem = yield* FileSystem.FileSystem;
  const ca = caFile ? yield* filesystem.readFileString(caFile) : undefined;
  if (caFile && !ca?.trim()) return yield* new AwsRelayStartupError({ stage: "database settings" });
  return {
    issuer,
    host: config.host,
    port: config.port,
    relay: {
      relayIssuer: issuer.origin,
      apns: null,
      apnsDeliveryJobSigningSecret: Redacted.make(""),
      cloudMintPrivateKey: config.cloudMintPrivateKey,
      cloudMintPublicKey: config.cloudMintPublicKey,
      titleCatConnectPublicJwk: config.titleCatConnectPublicJwk,
      managedEndpointBaseDomain: issuer.hostname,
      managedEndpointNamespace: "panther",
      managedEndpointProviderKind: "t3_relay",
    } satisfies RelayConfiguration.RelayConfiguration["Service"],
    postgres: {
      url: config.databaseUrl,
      host: database.hostname.replace(/^\[(.*)\]$/u, "$1"),
      ssl: ca === undefined ? false : { ca, rejectUnauthorized: true },
      applicationName: "panther-relay",
      minConnections: 1,
      maxConnections: 10,
      connectTimeout: "5 seconds",
      startupOptions: "",
      startupParameters: { statement_timeout: "7s", idle_in_transaction_session_timeout: "10s" },
    } satisfies PgClient.PgPoolConfig,
  };
});

type AwsRelayConfig = Effect.Success<ReturnType<typeof readConfig>>;

// A single relay process owns the buckets. Refuse new keys at capacity until the next window.
function makeRateLimiter(
  clock: Clock.Clock,
  { limit, periodSeconds }: { limit: number; periodSeconds: number },
) {
  const counts = new Map<string, number>();
  let window = -1;
  return (key: string) => {
    const next = Math.floor(clock.currentTimeMillisUnsafe() / (periodSeconds * 1000));
    if (window !== next) {
      window = next;
      counts.clear();
    }
    const count = counts.get(key);
    if ((count ?? 0) >= limit || (count === undefined && counts.size >= 16_384)) return false;
    counts.set(key, (count ?? 0) + 1);
    return true;
  };
}

const layerOfflineHookInbox = Layer.succeed(HookInbox.HookInbox, {
  hold: Effect.fn("PantherAwsRelay.disabledHookHold")(() => Effect.succeed(false)),
  wake: Effect.fn("PantherAwsRelay.disabledHookWake")(() => Effect.succeed(false)),
  clear: Effect.fn("PantherAwsRelay.clearDisabledHookInbox")(() => Effect.void),
});

const layerHeldHooks = Layer.effect(
  HeldHooks.HeldHooks,
  Effect.gen(function* () {
    const hooks = yield* HeldHooks.HeldHooks;
    return {
      resolveEndpoint: Effect.fn("PantherAwsRelay.resolveHookEndpoint")((endpointKey) =>
        hooks
          .resolveEndpoint(endpointKey)
          .pipe(
            Effect.map((endpoint) => (endpoint ? { ...endpoint, holdWhileOffline: false } : null)),
          ),
      ),
      setHoldWhileOffline: Effect.fn("PantherAwsRelay.setHookHolding")((input) =>
        input.holdWebhooksWhileOffline
          ? Effect.fail(
              new HookInbox.HookInboxError({
                operation: "hold",
                endpointKey: "",
                cause: "Offline webhook holding is unavailable",
              }),
            )
          : hooks.setHoldWhileOffline(input),
      ),
      wake: Effect.fn("PantherAwsRelay.disabledHookWake")(() => Effect.succeed(false)),
    };
  }),
).pipe(Layer.provide(HeldHooks.layer));

const notificationsUnavailable = "Mobile push delivery is unavailable";
const layerApnsDeliveryQueue = Layer.succeed(ApnsDeliveryQueue.ApnsDeliveryQueue, {
  enqueueLiveActivity: Effect.fn("PantherAwsRelay.disabledApnsLiveActivity")(
    ({ userId, deviceId, kind }) =>
      Effect.fail(
        new ApnsDeliveryQueue.ApnsDeliveryQueueSendError({
          operation: "send",
          jobId: null,
          kind,
          userId,
          deviceId,
          cause: notificationsUnavailable,
        }),
      ),
  ),
  enqueuePushNotification: Effect.fn("PantherAwsRelay.disabledApnsNotification")(
    ({ userId, deviceId }) =>
      Effect.fail(
        new ApnsDeliveryQueue.ApnsDeliveryQueueSendError({
          operation: "send",
          jobId: null,
          kind: "push_notification",
          userId,
          deviceId,
          cause: notificationsUnavailable,
        }),
      ),
  ),
});

const layerFcmDeliveryQueue = Layer.succeed(FcmDeliveryQueueSender.FcmDeliveryQueueSender, {
  send: Effect.fn("PantherAwsRelay.disabledFcmQueue")(() =>
    Effect.fail(new SendError({ message: notificationsUnavailable })),
  ),
});

const layerAccountEmails = Layer.succeed(AccountEmails.AccountEmails, {
  sendDeletionNotice: Effect.fn("PantherAwsRelay.disabledAccountEmail")(() =>
    Effect.fail(
      new AccountEmails.AccountEmailFailed({ cause: "Clerk account email is unavailable" }),
    ),
  ),
});

const layerMobileTelemetryDisabled = Layer.succeed(MobileTelemetry.MobileTelemetry, {
  handle: Effect.fn("PantherAwsRelay.disabledMobileTelemetry")(() =>
    Effect.succeed(HttpServerResponse.empty({ status: 404 })),
  ),
});

function makeRuntimeLayer(
  config: AwsRelayConfig,
  disconnect: (hostname: string, allocationId: string) => void,
) {
  const layerDatabase = Layer.effect(RelayDb.RelayDb, PgDrizzle.makeWithDefaults()).pipe(
    Layer.provide(PgClient.layer(config.postgres)),
  );
  return Layer.empty.pipe(
    Layer.provideMerge(MobileRegistrations.layer),
    Layer.provideMerge(AgentActivityPublisher.layer),
    Layer.provideMerge(EnvironmentConnector.layer),
    Layer.provideMerge(HostRequests.layer),
    Layer.provideMerge(EnvironmentLinker.layer),
    Layer.provideMerge(AccountDeletion.layer.pipe(Layer.provide(layerAccountEmails))),
    Layer.provideMerge(AwsManagedEndpoint.layer({ disconnect })),
    Layer.provideMerge(ApnsDeliveries.layer),
    Layer.provideMerge(FcmDeliveries.layer),
    Layer.provideMerge(
      Layer.succeed(FcmClient.FcmClient, {
        send: Effect.fn("PantherAwsRelay.disabledFcmClient")(() =>
          Effect.fail(new FcmClient.FcmClientError({ operation: "configuration", status: null })),
        ),
      }),
    ),
    Layer.provideMerge(ApnsClient.layer.pipe(Layer.provide(ApnsProviderTokens.layer))),
    Layer.provideMerge(layerHeldHooks),
    Layer.provideMerge(
      Layer.mergeAll(
        AgentActivityRows.layer,
        DeliveryAttempts.layer,
        Devices.layer,
        LiveActivities.layer,
        EnvironmentCredentials.layer,
        EnvironmentLinks.layer,
        EnvironmentPublishSignatures.layer,
        ManagedEndpointAllocations.layer,
        ManagedTunnelLimits.layer,
        HostRequests.layerStore,
        HostRequests.layerClerkAccountAddresses,
        layerOfflineHookInbox,
        layerApnsDeliveryQueue,
        layerFcmDeliveryQueue,
      ),
    ),
    Layer.provideMerge(DpopProofs.layer),
    Layer.provideMerge(T3ChatAccounts.layer),
    Layer.provideMerge(RelayTokens.layer.pipe(Layer.provideMerge(CloudMintSigner.layer))),
    Layer.provideMerge(RelayDb.RelayTransactions.layer),
    Layer.provideMerge(layerDatabase),
    Layer.provideMerge(RelayConfiguration.layer(config.relay)),
    Layer.provideMerge(Layer.mergeAll(NodeCryptoLayer.layer, FetchHttpClient.layer)),
  );
}

function makeApiLayer(clock: Clock.Clock) {
  const allowHostRequest = makeRateLimiter(clock, HostRequests.HOST_REQUEST_CREATE_RATE_LIMIT);
  const allowActivity = makeRateLimiter(
    clock,
    AgentActivityPublisher.AGENT_ACTIVITY_PUBLISH_RATE_LIMIT,
  );
  const allowHook = makeRateLimiter(clock, HookForwarder.RELAY_HOOK_RATE_LIMIT);
  const allowEndpoint = makeRateLimiter(clock, HookForwarder.RELAY_HOOK_ENDPOINT_RATE_LIMIT);
  const endpoints = Layer.mergeAll(
    RelayHttpApi.layerHealthApi,
    RelayHttpApi.layerMetadataApi,
    RelayHttpApi.layerMobileApi,
    RelayHttpApi.layerClientApi,
    RelayHttpApi.layerTokenApi,
    RelayHttpApi.layerDpopClientApi,
    RelayHttpApi.layerServerApi,
    RelayHttpApi.layerHostEnrollmentApi,
    HookForwarder.layerApi.pipe(Layer.provide(HookForwarder.layer)),
    MobileTelemetry.layerApi.pipe(Layer.provide(layerMobileTelemetryDisabled)),
    AccountDeletion.layerApi,
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(HostRequests.HostRequestRateLimiter, {
          allowCreate: Effect.fn("PantherAwsRelay.allowHostRequest")((key) =>
            Effect.succeed(allowHostRequest(key)),
          ),
        }),
        Layer.succeed(AgentActivityPublisher.AgentActivityPublishRateLimiter, {
          allow: Effect.fn("PantherAwsRelay.allowAgentActivityPublish")((key) =>
            Effect.succeed(allowActivity(key)),
          ),
        }),
        Layer.succeed(HookForwarder.HookRateLimiter, {
          allowHook: Effect.fn("PantherAwsRelay.allowHook")((key) =>
            Effect.succeed(allowHook(key)),
          ),
          allowEndpoint: Effect.fn("PantherAwsRelay.allowHookEndpoint")((key) =>
            Effect.succeed(allowEndpoint(key)),
          ),
        }),
      ),
    ),
    Layer.provideMerge(RelayHttpApi.layerClientAuth),
    Layer.provideMerge(RelayHttpApi.layerDpopClientAuth),
    Layer.provideMerge(RelayHttpApi.layerEnvironmentAuth),
  );
  return Layer.merge(
    Layer.mergeAll(
      HttpApiBuilder.layer(RelayApi, { openapiPath: "/openapi.json" }).pipe(
        Layer.provide(endpoints),
      ),
      HttpApiScalar.layer(RelayApi, { path: "/docs" }),
      RelayHttpApi.layerDocsRedirectRoute,
    ).pipe(Layer.provide(RelayHttpApi.layerCors)),
    RelayHttpApi.layerNotFoundRoute,
  );
}

const maintainRelay = Effect.gen(function* () {
  const [, failures] = yield* Effect.partition(
    [
      DpopProofs.DpopProofReplay.use((proofs) => proofs.pruneExpired),
      AgentActivityRows.AgentActivityRows.use((rows) => rows.prune),
      DeliveryAttempts.DeliveryAttempts.use((attempts) => attempts.pruneExpired),
      HostRequests.HostRequests.use((requests) => requests.pruneExpired),
      LiveActivities.LiveActivities.use((activities) => activities.clearExpiredAggregates),
      Devices.Devices.use((devices) => devices.pruneTokenless),
      EnvironmentLinks.EnvironmentLinks.use((links) => links.pruneRevoked),
      EnvironmentCredentials.EnvironmentCredentials.use((credentials) => credentials.pruneRevoked),
      AccountDeletion.AccountDeletion.use((accounts) => accounts.processPending),
    ],
    (task) => Unify.unify(task),
    { concurrency: 4 },
  );
  if (failures.length > 0) {
    yield* Effect.logWarning("Could not prune some expired relay state", {
      failures: failures.map((failure) => failure._tag),
    });
  }
}).pipe(
  Effect.timeout("2 minutes"),
  Effect.catch(() => Effect.logWarning("Relay maintenance exceeded its time limit")),
  Effect.repeat(Schedule.spaced("5 minutes")),
);

// Older relay handlers attach request URLs, proof IDs and persistence causes to their logs.
const layerRequestLogging = Logger.layer([
  Logger.make(({ message, ...entry }) => {
    const operation: unknown = Array.isArray(message) ? message[0] : message;
    Logger.defaultLogger.log({
      ...entry,
      cause: Cause.empty,
      message: typeof operation === "string" ? operation : "Panther relay request failed",
    });
  }),
]);

function clientIp(request: NodeHttp.IncomingMessage): string {
  // The target only accepts connections from the ALB. In append mode its final entry is the peer.
  const chain = request.headers["x-forwarded-for"];
  const forwarded = typeof chain === "string" ? chain.split(",").at(-1)?.trim() : undefined;
  return forwarded && NodeNet.isIP(forwarded)
    ? forwarded
    : (request.socket.remoteAddress ?? "unknown");
}

function ipAuthority(authority: string): boolean {
  const match = /^(?:\[([a-f0-9:]+)\]|([0-9.]+))(?::[0-9]{1,5})?$/i.exec(authority);
  return match !== null && NodeNet.isIP(match[1] ?? match[2] ?? "") !== 0;
}

const serve = Effect.fn("PantherAwsRelay.serve")(function* () {
  const config = yield* readConfig();
  const scope = yield* Effect.scope;
  const clock = yield* Clock.Clock;
  let ingress: ReturnType<typeof createPantherReverseIngress> | undefined;
  const services = yield* Layer.build(
    makeRuntimeLayer(config, (hostname, allocationId) =>
      ingress?.disconnect(hostname, allocationId),
    ),
  );
  const requestServices = Context.merge(services, yield* Layer.build(layerRequestLogging));
  const transport = Context.get(services, AwsManagedEndpoint.AwsManagedEndpointTransport);
  const authorizeConnector = (token: string) =>
    Effect.runPromiseWith(requestServices)(
      transport.authorizeConnector(token).pipe(
        Effect.timeout("4 seconds"),
        Effect.catch(() =>
          Effect.logWarning("Reverse connector authorization unavailable").pipe(Effect.as(null)),
        ),
      ),
    );
  const reverseIngress = createPantherReverseIngress({
    relayOrigin: config.issuer.origin,
    authorizeConnector,
  });
  ingress = reverseIngress;
  const closeIngress = () => {
    ingress?.close();
    ingress = undefined;
  };
  yield* Effect.addFinalizer(() => Effect.sync(closeIngress));
  const api = yield* HttpRouter.toHttpEffect(makeApiLayer(clock)).pipe(
    Effect.provideService(HttpRouter.RouterConfig, RelayHttpApi.RELAY_HTTP_ROUTER_CONFIG),
    Effect.provideContext(requestServices),
    RelayHttpApi.withoutCapturedParentSpan,
  );
  const instrumentedApi = RelayHttpApi.traceRelayHttpRequestWith(api, Layer.empty);
  const handler = yield* NodeHttpServer.makeHandler(
    Effect.gen(function* () {
      const incoming = yield* HttpServerRequest.HttpServerRequest;
      const request = incoming.modify({
        protocol: "https",
        headers: Headers.set(incoming.headers, "host", config.issuer.host),
      });
      return yield* instrumentedApi.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, request),
      );
    }).pipe(
      Effect.provideContext(requestServices),
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.mebibytes(1)),
      Effect.interruptible,
    ),
    { scope },
  ).pipe(RelayHttpApi.withoutCapturedParentSpan);
  const allowApi = makeRateLimiter(clock, { limit: 1_000, periodSeconds: 60 });
  const allowAnyApi = makeRateLimiter(clock, { limit: 12_000, periodSeconds: 60 });
  const server = NodeHttp.createServer(
    {
      maxHeaderSize: 24 * 1024,
      requestTimeout: 45_000,
      headersTimeout: 15_000,
      connectionsCheckingInterval: 5_000,
      keepAliveTimeout: 65_000,
    },
    (request, response) => {
      const authority = request.headers.host?.toLowerCase() ?? "";
      const validAuthority = request.headersDistinct.host?.length === 1;
      const validPath = request.url?.startsWith("/") && !request.url.startsWith("//");
      if (!validAuthority || !validPath) {
        response.writeHead(400).end();
        return;
      }
      if (reverseIngress.handleRequest(request, response)) return;
      const health = request.method === "GET" && request.url === "/health";
      if (authority !== config.issuer.host && !(health && ipAuthority(authority))) {
        response.writeHead(404).end();
        return;
      }
      const ip = clientIp(request);
      if (!health && (!allowApi(ip) || !allowAnyApi("relay"))) {
        response.writeHead(429, { "cache-control": "no-store", "retry-after": "60" }).end();
        return;
      }
      request.headers["cf-connecting-ip"] = ip;
      handler(request, response);
    },
  );
  server.on("upgrade", (request, socket, head) => {
    if (
      request.headersDistinct.host?.length !== 1 ||
      !reverseIngress.handleUpgrade(request, socket, head)
    ) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    }
  });
  yield* Effect.acquireRelease(
    Effect.callback<void, AwsRelayStartupError>((resume) => {
      const onError = (cause: Error) =>
        resume(Effect.fail(new AwsRelayStartupError({ stage: "listen", cause })));
      server.once("error", onError);
      server.listen(config.port, config.host, () => {
        server.off("error", onError);
        resume(Effect.void);
      });
    }),
    () =>
      Effect.sync(closeIngress).pipe(
        Effect.andThen(
          Effect.callback<void>((resume) => {
            server.close(() => resume(Effect.void));
          }).pipe(
            Effect.interruptible,
            Effect.timeoutOption("5 seconds"),
            Effect.tap((result) =>
              Effect.sync(() => {
                if (Option.isNone(result)) server.closeAllConnections();
              }),
            ),
          ),
        ),
        Effect.asVoid,
      ),
  );
  yield* maintainRelay.pipe(Effect.provideContext(services), Effect.forkScoped);
  yield* Effect.logInfo("Panther relay is listening", { port: config.port });
  return yield* Effect.never;
});

if (import.meta.main) {
  serve().pipe(
    Effect.scoped,
    Effect.provide(NodeHttpServer.layerHttpServices),
    Effect.tapError((error) =>
      Effect.logError("Panther relay startup failed", {
        stage: error._tag === "AwsRelayStartupError" ? error.stage : error._tag,
      }),
    ),
    NodeRuntime.runMain({ disableErrorReporting: true }),
  );
}
