import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  AuthWebSocketTicketResult,
  type EnvironmentSessionPrincipalShape,
  EnvironmentHttpApi,
  EventId,
  type OrchestrationV2AppThread,
  PANTHER_CHROME_SHARE_SOCKET_PATH,
  PANTHER_CHROME_SHARE_TICKET_PATH,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
} from "effect/http";
import { HttpApi, HttpApiBuilder } from "effect/http-api";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PreviewAutomationBroker from "../mcp/PreviewAutomationBroker.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ChromeShareAuthorization from "./ChromeShareAuthorization.ts";
import * as ChromeShareHttp from "./chromeShareHttp.ts";

const origin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const otherExtension = "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const projectId = ProjectId.make("chrome-share-project");
const threadId = ThreadId.make("chrome-share-thread");
const sessionId = AuthSessionId.make("chrome-share-session");
const instanceId = ProviderInstanceId.make("chrome-share-agent");
const principal: EnvironmentSessionPrincipalShape = {
  sessionId,
  subject: "one-time-token",
  method: "dpop-access-token",
  scopes: new Set([AuthOrchestrationOperateScope]),
  proofKeyThumbprint: "chrome-proof",
};

const layerSettings = ServerSettings.layerTest();
const layerState = Layer.mergeAll(
  OrchestrationEventStore.layer,
  ProjectionStore.layer,
  layerSettings,
);
const layerTest = ChromeShareAuthorization.layer.pipe(
  Layer.provideMerge(Layer.merge(layerState, AuthSessions.layer)),
  Layer.provide(Sqlite.layerMemory),
  Layer.provide(NodeCrypto.layer),
);
const layerSocketTest = HttpRouter.serve(
  Layer.merge(
    HttpApiBuilder.layer(
      HttpApi.make("environment").add(EnvironmentHttpApi.groups.pantherChromeShare),
    ).pipe(
      Layer.provide(ChromeShareHttp.ticketLayer),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
    ),
    ChromeShareHttp.socketLayer,
  ),
  { disableListenLog: true },
).pipe(
  Layer.provideMerge(Layer.merge(ChromeShareAuthorization.layer, PreviewAutomationBroker.layer)),
  Layer.provideMerge(EnvironmentAuth.layer),
  Layer.provideMerge(layerState),
  Layer.provide(
    ServerEnvironment.layer.pipe(
      Layer.provide(layerSettings),
      Layer.provide(ServerSecretStore.layer),
    ),
  ),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "panther-share-test-" })),
  Layer.provide(Sqlite.layerMemory),
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provide(NodeServices.layer),
  Layer.provide(NodeCrypto.layer),
);

const seed = Effect.fnUntraced(function* () {
  const now = yield* DateTime.now;
  const thread: OrchestrationV2AppThread = {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Shared tab",
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
    activeProviderThreadId: null,
    branch: null,
    worktreePath: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
  const sessions = yield* AuthSessions.AuthSessionRepository;
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  yield* sessions.create({
    sessionId,
    subject: principal.subject,
    method: principal.method,
    scopes: [...principal.scopes],
    issuedAt: now,
    expiresAt: DateTime.add(now, { hours: 1 }),
    ...(principal.proofKeyThumbprint ? { proofKeyThumbprint: principal.proofKeyThumbprint } : {}),
    client: {
      label: "Panther for Chrome",
      ipAddress: null,
      userAgent: null,
      deviceType: "desktop",
      os: null,
      browser: "Chrome",
    },
  });
  yield* projection.apply({
    id: EventId.make("chrome-share-thread-create"),
    type: "thread.created",
    threadId,
    occurredAt: now,
    payload: thread,
  });
  return thread;
});

it.effect("only the paired Chrome origin can redeem a ticket, and only once", () =>
  Effect.gen(function* () {
    yield* seed();
    const auth = yield* ChromeShareAuthorization.ChromeShareAuthorization;
    const issued = yield* auth.issue(threadId, principal, origin);
    const token = Redacted.value(issued.ticket);
    expect(yield* auth.redeem(token, otherExtension)).toBeNull();
    const redeemed = yield* Effect.all([auth.redeem(token, origin), auth.redeem(token, origin)], {
      concurrency: "unbounded",
    });
    expect(redeemed.filter((grant) => grant !== null)).toEqual([
      { sessionId, threadId, proofKeyThumbprint: "chrome-proof" },
    ]);

    const expired = yield* auth.issue(threadId, principal, origin);
    yield* TestClock.adjust("30 seconds");
    expect(yield* auth.redeem(Redacted.value(expired.ticket), origin)).toBeNull();

    const revoked = yield* auth.issue(threadId, principal, origin);
    const sessions = yield* AuthSessions.AuthSessionRepository;
    yield* sessions.revoke({ sessionId, revokedAt: yield* DateTime.now });
    expect(yield* auth.redeem(Redacted.value(revoked.ticket), origin)).toBeNull();
  }).pipe(Effect.provide(layerTest)),
);

it.effect("shares require write access, a live thread, and the project's browser permission", () =>
  Effect.gen(function* () {
    const thread = yield* seed();
    const auth = yield* ChromeShareAuthorization.ChromeShareAuthorization;
    const denied = (session: EnvironmentSessionPrincipalShape, requestOrigin: string) =>
      auth.issue(threadId, session, requestOrigin).pipe(Effect.flip);

    expect((yield* denied({ ...principal, scopes: new Set() }, origin))._tag).toBe(
      "EnvironmentHttpForbiddenError",
    );
    expect((yield* denied(principal, "https://example.test"))._tag).toBe(
      "EnvironmentHttpForbiddenError",
    );
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateSettings({
      projectSettingsOverrides: { [projectId]: { enableAgentBrowserAccess: false } },
    });
    expect((yield* denied(principal, origin)).message).toContain("turned off");
    expect((yield* auth.authorizeThread(threadId).pipe(Effect.flip)).message).toContain(
      "turned off",
    );
    const connector = yield* auth.issue(undefined, principal, origin);
    expect(yield* auth.redeem(Redacted.value(connector.ticket), origin)).toEqual({
      sessionId,
      proofKeyThumbprint: "chrome-proof",
    });
    const projection = yield* ProjectionStore.ProjectionStoreV2;
    const now = yield* DateTime.now;
    yield* projection.apply({
      id: EventId.make("chrome-share-thread-archive"),
      type: "thread.archived",
      threadId,
      occurredAt: now,
      payload: { ...thread, archivedAt: now },
    });
    expect((yield* denied(principal, origin)).message).toContain("writable Panther thread");
    expect((yield* auth.authorizeThread(threadId).pipe(Effect.flip)).message).toContain(
      "writable Panther thread",
    );
  }).pipe(Effect.provide(layerTest)),
);

it.effect("an environment-wide grant requires a paired device key", () =>
  Effect.gen(function* () {
    const auth = yield* ChromeShareAuthorization.ChromeShareAuthorization;
    const bearer = { ...principal, method: "bearer-access-token" as const };
    const unpaired = { ...principal, subject: "cli" };
    for (const issuer of [bearer, unpaired]) {
      expect((yield* auth.issue(undefined, issuer, origin).pipe(Effect.flip))._tag).toBe(
        "EnvironmentHttpForbiddenError",
      );
    }
  }).pipe(Effect.provide(layerTest)),
);

it.live("the registered socket consumes the HTTP ticket and closes on revocation", () =>
  Effect.gen(function* () {
    yield* seed();
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const address = HttpServer.formatAddress((yield* HttpServer.HttpServer).address);
    const paired = yield* auth.issueSession({ scopes: [AuthOrchestrationOperateScope] });
    const broadBearer = yield* HttpClient.execute(
      HttpClientRequest.post(PANTHER_CHROME_SHARE_TICKET_PATH).pipe(
        HttpClientRequest.bearerToken(paired.token),
        HttpClientRequest.setHeader("origin", origin),
        HttpClientRequest.bodyJsonUnsafe({}),
      ),
    );
    expect(broadBearer.status).toBe(403);
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(PANTHER_CHROME_SHARE_TICKET_PATH).pipe(
        HttpClientRequest.bearerToken(paired.token),
        HttpClientRequest.setHeader("origin", origin),
        HttpClientRequest.bodyJsonUnsafe({ threadId }),
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const issued = yield* HttpClientResponse.schemaBodyJson(AuthWebSocketTicketResult)(response);
    const socketUrl = new URL(PANTHER_CHROME_SHARE_SOCKET_PATH, address);
    socketUrl.protocol = "ws:";
    socketUrl.searchParams.set("wsTicket", Redacted.value(issued.ticket));
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => new NodeWS.WebSocket(socketUrl, { origin })),
      (client) => Effect.sync(() => client.terminate()),
    );
    yield* Effect.promise(
      () =>
        new Promise<void>((resolve, reject) => {
          socket.once("open", resolve);
          socket.once("error", reject);
        }),
    );
    const closed = new Promise<number>((resolve) => socket.once("close", resolve));
    expect(yield* auth.revokeSession(paired.sessionId)).toBe(true);
    expect(yield* Effect.promise(() => closed)).toBe(1001);
  }).pipe(Effect.scoped, Effect.provide(layerSocketTest)),
);
