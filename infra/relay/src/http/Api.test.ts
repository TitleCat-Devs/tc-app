import * as HttpServer from "effect/http/HttpServer";
import {
  RelayAccessTokenType,
  RelayClientAuth,
  RelayClientPrincipal,
  type RelayClientDeviceRecord,
  RelayDpopTokenExchangeGrantType,
  RelayEnvironmentConnectScope,
  RelayExchangeDpopAccessTokenEndpoint,
  RelayJwtSubjectTokenType,
  RelayWebClientId,
} from "@t3tools/contracts/relay";
import * as EnvironmentLinker from "../environments/EnvironmentLinker.ts";
import * as RelayTokens from "../auth/RelayTokens.ts";
import * as Devices from "../agentActivity/Devices.ts";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync.
import * as NodeCrypto from "node:crypto";
import { createClerkClient, verifyToken } from "@clerk/backend";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Base64Url from "effect/encoding/Base64Url";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { EnvironmentId } from "@t3tools/contracts";
import { RelayEnvironmentAuth, RelayApi } from "@t3tools/contracts/relay";
import { RELAY_MANAGED_TUNNEL_RECOVERY_TYP, signRelayJwt } from "@t3tools/shared/relayJwt";
import { computeDpopJwkThumbprint, verifyDpopProof } from "@t3tools/shared/dpop";
import { DpopPublicJwk } from "@t3tools/shared/dpopCommon";

import {
  recoverEnvironmentTunnelRecord,
  registerEnvironmentTunnelRecovery,
  unlinkEnvironmentRecord,
  verifyRelayClientBearerToken,
  verifyEnvironmentTunnelRecoveryProof,
} from "./Api.ts";
import * as RelayHttpApi from "./Api.ts";
import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import * as EnvironmentCredentials from "../environments/EnvironmentCredentials.ts";
import * as HookInbox from "../hooks/HookInbox.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as ManagedEndpointAllocations from "../environments/ManagedEndpointAllocations.ts";
import * as ManagedEndpointProvider from "../environments/ManagedEndpointProvider.ts";
import * as HostRequests from "../environments/HostRequests.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import * as T3ChatAccounts from "../t3chat/T3ChatAccounts.ts";
import * as TitleCatConnectIdentity from "../panther/TitleCatConnectIdentity.ts";
import * as DpopProofs from "../auth/DpopProofs.ts";

vi.mock("@clerk/backend", () => ({
  createClerkClient: vi.fn(),
  verifyToken: vi.fn(),
}));

const relaySettings: RelayConfiguration.RelayConfiguration["Service"] = {
  relayIssuer: "https://relay.example.test",
  apns: {
    teamId: "apns-team",
    keyId: "apns-key",
    privateKey: Redacted.make("apns-private-key"),
    bundleId: "com.example.t3",
    environment: "sandbox",
  },
  clerkSecretKey: Redacted.make("clerk-secret-key"),
  clerkPublishableKey: "pk_test_test",
  clerkJwtAudience: "t3-code-relay",
  apnsDeliveryJobSigningSecret: Redacted.make("apns-delivery-secret"),
  cloudMintPrivateKey: Redacted.make("cloud-mint-private-key"),
  cloudMintPublicKey: "cloud-mint-public-key",
  managedEndpointBaseDomain: undefined,
  managedEndpointNamespace: undefined,
};
const decodeTitleCatPublicJwk = Schema.decodeEffect(TitleCatConnectIdentity.PublicJwkConfig);
const decodeDpopPublicKey = Schema.decodeUnknownEffect(DpopPublicJwk);

describe("device listing compatibility", () => {
  it.effect("keeps v1 iOS-only while v2 returns every platform for the same account", () => {
    const iphone: RelayClientDeviceRecord = {
      deviceId: "iphone",
      label: "iPhone",
      platform: "ios",
      iosMajorVersion: 18,
      appVersion: "1.0.0",
      notifications: {
        enabled: true,
        notifyOnApproval: true,
        notifyOnInput: true,
        notifyOnCompletion: true,
        notifyOnFailure: true,
      },
      liveActivities: { enabled: true },
      updatedAt: "2026-09-09T00:00:00.000Z",
    };
    const android: RelayClientDeviceRecord = {
      ...iphone,
      deviceId: "android",
      label: "Android",
      platform: "android",
      iosMajorVersion: null,
      androidApiLevel: 36,
    };
    const layerHandlers = RelayHttpApi.layerClientApi.pipe(
      HttpRouter.provideRequest(
        Layer.mergeAll(
          Layer.mock(EnvironmentCredentials.EnvironmentCredentials, {}),
          Layer.mock(EnvironmentLinks.EnvironmentLinks, {}),
          Layer.mock(ManagedEndpointProvider.ManagedEndpointProvider, {}),
          Layer.mock(RelayDb.RelayTransactions, {}),
          Layer.mock(HookInbox.HookInbox, {}),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(RelayConfiguration.RelayConfiguration, relaySettings),
          NodeCryptoLayer.layer,
          Layer.mock(RelayTokens.RelayTokens, { resolveDpopAccessTokenScopes: () => null }),
          Layer.mock(EnvironmentLinker.EnvironmentLinker, {}),
          Layer.mock(EnvironmentLinks.EnvironmentLinks, {}),
          Layer.mock(ManagedEndpointProvider.ManagedEndpointProvider, {}),
          Layer.mock(Devices.Devices, {
            listForUser: ({ userId }) => {
              expect(userId).toBe("user-1");
              return Effect.succeed([iphone, android]);
            },
          }),
          Layer.mock(T3ChatAccounts.T3ChatAccounts, { available: false }),
          Layer.mock(ManagedTunnelLimits.ManagedTunnelLimits, {}),
          Layer.mock(HostRequests.HostRequests, {}),
        ),
      ),
      Layer.provideMerge(
        Layer.succeed(RelayClientAuth, {
          clientBearer: (effect) =>
            Effect.provideService(effect, RelayClientPrincipal, {
              userId: "user-1",
              token: "test-token",
            }),
        }),
      ),
    );
    return Effect.gen(function* () {
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.client)).pipe(
              Layer.provide(layerHandlers),
              Layer.provide(HttpServer.layerServices),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      for (const [version, devices] of [
        ["v1", [iphone]],
        ["v2", [iphone, android]],
      ] as const) {
        const response = yield* Effect.promise(() =>
          app.handler(
            new Request(`https://relay.example.test/${version}/client/devices`, {
              headers: { authorization: "Bearer test-token" },
            }),
          ),
        );
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(yield* Effect.promise(() => response.json())).toEqual({ devices });
      }
    }).pipe(Effect.scoped);
  });
});

describe("Cloudflare rate-limit retry hint", () => {
  const provisioningFailed = (cause?: unknown) =>
    new ManagedEndpointProvider.ManagedEndpointProvisioningFailed({
      userId: "user-1",
      environmentId: "env-1",
      stage: "ensure-tunnel",
      ...(cause === undefined
        ? {}
        : {
            cause: new ManagedEndpointProvider.ManagedEndpointTunnelClientError({
              operation: "list",
              cause,
            }),
          }),
    });

  const linkResponse = (failure: ManagedEndpointProvider.ManagedEndpointProvisioningFailed) => {
    const layerHandlers = RelayHttpApi.layerClientApi.pipe(
      HttpRouter.provideRequest(
        Layer.mergeAll(
          Layer.mock(EnvironmentCredentials.EnvironmentCredentials, {}),
          Layer.mock(EnvironmentLinks.EnvironmentLinks, {}),
          Layer.mock(ManagedEndpointProvider.ManagedEndpointProvider, {}),
          Layer.mock(RelayDb.RelayTransactions, {}),
          Layer.mock(HookInbox.HookInbox, {}),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(RelayConfiguration.RelayConfiguration, relaySettings),
          NodeCryptoLayer.layer,
          Layer.mock(RelayTokens.RelayTokens, { resolveDpopAccessTokenScopes: () => null }),
          Layer.mock(EnvironmentLinker.EnvironmentLinker, { link: () => Effect.fail(failure) }),
          Layer.mock(EnvironmentLinks.EnvironmentLinks, {}),
          Layer.mock(ManagedEndpointProvider.ManagedEndpointProvider, {}),
          Layer.mock(Devices.Devices, {}),
          Layer.mock(T3ChatAccounts.T3ChatAccounts, { available: false }),
          Layer.mock(ManagedTunnelLimits.ManagedTunnelLimits, {}),
          Layer.mock(HostRequests.HostRequests, {}),
        ),
      ),
      Layer.provideMerge(
        Layer.succeed(RelayClientAuth, {
          clientBearer: (effect) =>
            Effect.provideService(effect, RelayClientPrincipal, {
              userId: "user-1",
              token: "test-token",
            }),
        }),
      ),
    );
    return Effect.acquireRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.client)).pipe(
            Layer.provide(layerHandlers),
            Layer.provide(HttpServer.layerServices),
          ),
          { disableLogger: true },
        ),
      ),
      (app) => Effect.promise(() => app.dispose()),
    ).pipe(
      Effect.flatMap((app) =>
        Effect.promise(() =>
          app.handler(
            new Request("https://relay.example.test/v1/client/environment-links", {
              method: "POST",
              headers: { authorization: "Bearer test-token", "content-type": "application/json" },
              body: JSON.stringify({
                proof: "signed-proof",
                notificationsEnabled: true,
                liveActivitiesEnabled: true,
                managedTunnelsEnabled: true,
              }),
            }),
          ),
        ),
      ),
    );
  };

  it.effect("tells a link refused during a Cloudflare pause when to retry", () =>
    Effect.gen(function* () {
      const paused = yield* linkResponse(
        provisioningFailed(
          new ManagedEndpointProvider.CloudflareApiPaused({ retryAfterMillis: 24_100 }),
        ),
      );
      expect(paused.status).toBe(503);
      expect(paused.headers.get("retry-after")).toBe("25");

      const other = yield* linkResponse(provisioningFailed());
      expect(other.status).toBe(503);
      expect(other.headers.get("retry-after")).toBeNull();
    }).pipe(Effect.scoped),
  );
});

describe("relay client authentication", () => {
  const titleCatSettings = {
    relayIssuer: "https://panther.titlecat.com",
    apns: null,
    apnsDeliveryJobSigningSecret: relaySettings.apnsDeliveryJobSigningSecret,
    cloudMintPrivateKey: relaySettings.cloudMintPrivateKey,
    cloudMintPublicKey: relaySettings.cloudMintPublicKey,
    managedEndpointBaseDomain: undefined,
    managedEndpointNamespace: undefined,
  } satisfies RelayConfiguration.RelayConfiguration["Service"];

  const p256 = () => NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const titleCatClaims = (now: number) => ({
    iss: "https://app.titlecat.com/titlecat-admin",
    sub: "titlecat:123",
    aud: titleCatSettings.relayIssuer,
    purpose: "panther-connect",
    iat: now,
    exp: now + 60,
  });
  const encode = (value: unknown) =>
    Base64Url.encode(new TextEncoder().encode(JSON.stringify(value)));
  const sign = (key: NodeCrypto.KeyObject, header: object, claims: object) => {
    const signingInput = `${encode({ alg: "ES256", ...header })}.${encode(claims)}`;
    const signature = NodeCrypto.sign("sha256", new TextEncoder().encode(signingInput), {
      key,
      dsaEncoding: "ieee-p1363",
    });
    return `${signingInput}.${Base64Url.encode(signature)}`;
  };

  it.effect("accepts only signed TitleCat connector grants for this relay on bearer routes", () =>
    Effect.gen(function* () {
      const { publicKey, privateKey } = p256();
      const titleCatConnectPublicJwk = yield* decodeTitleCatPublicJwk(
        JSON.stringify(publicKey.export({ format: "jwk" })),
      );
      const config = { ...titleCatSettings, titleCatConnectPublicJwk };
      const now = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
      const claims = titleCatClaims(now);

      expect(
        yield* verifyRelayClientBearerToken(config, sign(privateKey, { typ: "JWT" }, claims)),
      ).toEqual({ sub: "titlecat:123", mode: "titlecat_bearer" });

      for (const changes of [
        { iss: "https://unrelated.example.test" },
        { aud: "https://other.example.test" },
        { aud: [claims.aud, "https://other.example.test"] },
        { purpose: "workspace" },
        { sub: "titlecat:0123" },
        { exp: now + 301 },
        { iat: now - 60, exp: now },
        { iat: now + 1 },
        { cnf: { jkt: "A".repeat(43) } },
      ]) {
        const error = yield* Effect.flip(
          verifyRelayClientBearerToken(
            config,
            sign(privateKey, { typ: "JWT" }, { ...claims, ...changes }),
          ),
        );
        expect(error._tag).toBe("TitleCatConnectGrantRejected");
      }

      const wrongSignature = sign(p256().privateKey, { typ: "JWT" }, claims);
      const mixedMode = { ...relaySettings, ...config };
      vi.mocked(verifyToken).mockClear();
      expect(
        (yield* Effect.flip(verifyRelayClientBearerToken(mixedMode, wrongSignature)))._tag,
      ).toBe("TitleCatConnectGrantRejected");
      expect(verifyToken).not.toHaveBeenCalled();

      expect(
        (yield* Effect.flip(
          decodeTitleCatPublicJwk(JSON.stringify(privateKey.export({ format: "jwk" }))),
        ))._tag,
      ).toBe("SchemaError");
    }).pipe(Effect.provide(NodeCryptoLayer.layerSignature)),
  );

  it.live("exchanges a bound TitleCat grant only with its matching DPoP proof", () =>
    Effect.gen(function* () {
      const issuer = p256();
      const titleCatConnectPublicJwk = yield* decodeTitleCatPublicJwk(
        JSON.stringify(issuer.publicKey.export({ format: "jwk" })),
      );
      const client = p256();
      const anotherClient = p256();
      const publicJwk = yield* decodeDpopPublicKey(client.publicKey.export({ format: "jwk" }));
      const anotherPublicJwk = yield* decodeDpopPublicKey(
        anotherClient.publicKey.export({ format: "jwk" }),
      );
      const thumbprint = computeDpopJwkThumbprint(publicJwk);
      const url = new URL(RelayExchangeDpopAccessTokenEndpoint.path, titleCatSettings.relayIssuer);
      const now = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
      const body = new URLSearchParams({
        grant_type: RelayDpopTokenExchangeGrantType,
        subject_token_type: RelayJwtSubjectTokenType,
        requested_token_type: RelayAccessTokenType,
        subject_token: sign(
          issuer.privateKey,
          { typ: "JWT" },
          {
            ...titleCatClaims(now),
            cnf: { jkt: thumbprint },
          },
        ),
        resource: titleCatSettings.relayIssuer,
        client_id: RelayWebClientId,
        scope: RelayEnvironmentConnectScope,
      });
      const issue = vi.fn(() => Effect.succeed("relay-access-token"));
      const layerToken = RelayHttpApi.layerTokenApi.pipe(
        Layer.provide(
          Layer.mergeAll(
            RelayConfiguration.layer({ ...titleCatSettings, titleCatConnectPublicJwk }),
            NodeCryptoLayer.layer,
            Layer.mock(RelayTokens.RelayTokens, {
              resolveDpopAccessTokenScopes: () => [RelayEnvironmentConnectScope],
              issueDpopAccessToken: issue,
            }),
            Layer.mock(DpopProofs.DpopProofReplay, {
              verifyAndConsume: (input) => {
                const verified = verifyDpopProof({
                  ...input,
                  nowEpochSeconds: Math.floor(input.now.epochMilliseconds / 1_000),
                });
                return verified.ok
                  ? Effect.succeed(verified.thumbprint)
                  : Effect.fail(new DpopProofs.DpopProofRejected({ code: verified.code }));
              },
            }),
          ),
        ),
      );
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.token)).pipe(
              Layer.provide(layerToken),
              Layer.provide(HttpServer.layerServices),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      for (const [key, jwk, status] of [
        [anotherClient.privateKey, anotherPublicJwk, 401],
        [client.privateKey, publicJwk, 200],
      ] as const) {
        const proof = sign(
          key,
          { typ: "dpop+jwt", jwk },
          {
            htm: "POST",
            htu: url.href,
            iat: now,
            jti: `proof-${status}`,
          },
        );
        const response = yield* Effect.promise(() =>
          app.handler(
            new Request(url, { method: "POST", body, headers: { dpop: proof, host: url.host } }),
          ),
        );
        expect(response.status).toBe(status);
      }
      expect(issue).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          userId: "titlecat:123",
          proofKeyThumbprint: thumbprint,
        }),
      );
    }).pipe(Effect.scoped),
  );

  it.effect("preserves the existing Clerk session JWT path", () =>
    Effect.gen(function* () {
      vi.mocked(verifyToken).mockResolvedValue({
        sub: "user_session",
        aud: relaySettings.clerkJwtAudience,
      } as never);

      expect(yield* verifyRelayClientBearerToken(relaySettings, "session-token")).toEqual({
        sub: "user_session",
        mode: "clerk_session_bearer",
      });
      expect(verifyToken).toHaveBeenCalledWith("session-token", {
        secretKey: "clerk-secret-key",
        audience: relaySettings.clerkJwtAudience,
      });
      expect(createClerkClient).not.toHaveBeenCalled();
    }).pipe(
      Effect.provide(NodeCryptoLayer.layerSignature),
      Effect.ensuring(
        Effect.sync(() => {
          vi.mocked(verifyToken).mockReset();
          vi.mocked(createClerkClient).mockReset();
        }),
      ),
    ),
  );

  it.effect("falls back to Clerk OAuth token verification for the headless CLI", () =>
    Effect.gen(function* () {
      vi.mocked(verifyToken).mockRejectedValue(new Error("not a session JWT"));
      vi.mocked(createClerkClient).mockReturnValue({
        authenticateRequest: vi.fn().mockResolvedValue({
          isAuthenticated: true,
          toAuth: () => ({ userId: "user_oauth" }),
        }),
      } as never);

      expect(yield* verifyRelayClientBearerToken(relaySettings, "oauth-token")).toEqual({
        sub: "user_oauth",
        mode: "clerk_oauth_bearer",
      });
      expect(createClerkClient).toHaveBeenCalledWith({
        secretKey: "clerk-secret-key",
        publishableKey: "pk_test_test",
      });
    }).pipe(
      Effect.provide(NodeCryptoLayer.layerSignature),
      Effect.ensuring(
        Effect.sync(() => {
          vi.mocked(verifyToken).mockReset();
          vi.mocked(createClerkClient).mockReset();
        }),
      ),
    ),
  );
});

describe("relay environment authentication", () => {
  it.effect("preserves credential lookup persistence failures as internal errors", () => {
    const failure = new EnvironmentCredentials.EnvironmentCredentialAuthenticatePersistenceError({
      stage: "lookup-credential",
      cause: "database unavailable",
    });
    const credentials: EnvironmentCredentials.EnvironmentCredentials["Service"] = {
      create: () => Effect.die("unused create"),
      authenticate: () => Effect.fail(failure),
      revokeForEnvironmentPublicKey: () => Effect.die("unused revoke"),
      pruneRevoked: Effect.die("unused pruneRevoked"),
    };

    return Effect.gen(function* () {
      const auth = yield* RelayEnvironmentAuth;
      const error = yield* Effect.flip(
        auth.environmentBearer(Effect.succeed(HttpServerResponse.empty()), {
          credential: Redacted.make("environment-credential"),
          endpoint: {} as never,
          group: {} as never,
        }),
      );

      expect(Predicate.isTagged(error, "RelayInternalError")).toBe(true);
      if (Predicate.isTagged(error, "RelayInternalError")) {
        expect(error.reason).toBe("persistence_failed");
      }
    }).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request("https://relay.test/v1/server/link")),
      ),
      Effect.provideService(HttpServerRequest.ParsedSearchParams, {}),
      Effect.provideService(HttpRouter.RouteContext, {
        params: {},
        route: {} as never,
      }),
      Effect.provide(
        RelayHttpApi.layerEnvironmentAuth.pipe(
          Layer.provide(Layer.succeed(EnvironmentCredentials.EnvironmentCredentials, credentials)),
        ),
      ),
      Effect.scoped,
    );
  });
});

function layerRelayUnlinkTest(input?: {
  readonly withTransaction?: RelayDb.RelayTransactions["Service"]["withTransaction"];
  readonly getForUser?: EnvironmentLinks.EnvironmentLinks["Service"]["getForUser"];
  readonly revokeForUser?: EnvironmentLinks.EnvironmentLinks["Service"]["revokeForUser"];
  readonly revokeCredential?: EnvironmentCredentials.EnvironmentCredentials["Service"]["revokeForEnvironmentPublicKey"];
  readonly prepareDeprovision?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["prepareDeprovision"];
  readonly deprovision?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["deprovision"];
  readonly provision?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["provision"];
  readonly reconcileOrigin?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["reconcileOrigin"];
  readonly release?: ManagedEndpointProvider.ManagedEndpointProvider["Service"]["release"];
  readonly clearInbox?: HookInbox.HookInbox["Service"]["clear"];
}) {
  return Layer.mergeAll(
    Layer.mock(HookInbox.HookInbox, {
      clear: input?.clearInbox ?? (() => Effect.void),
    }),
    Layer.succeed(
      RelayDb.RelayTransactions,
      RelayDb.RelayTransactions.of({
        withTransaction: input?.withTransaction ?? ((effect) => effect),
      }),
    ),
    Layer.succeed(
      EnvironmentLinks.EnvironmentLinks,
      EnvironmentLinks.EnvironmentLinks.of({
        upsert: () => Effect.die("unused upsert"),
        listDeliveryUsersForEnvironment: () => Effect.die("unused listDeliveryUsersForEnvironment"),
        listForUser: () => Effect.die("unused listForUser"),
        getForUser: input?.getForUser ?? (() => Effect.succeed(null)),
        findActiveManagedForEnvironment: () => Effect.die("unused findActiveManagedForEnvironment"),
        updateLiveActivityPreference: () =>
          Effect.die("unexpected Live Activity preference update"),
        setHoldWebhooksWhileOffline: () => Effect.die("unused setHoldWebhooksWhileOffline"),
        revokeForUser: input?.revokeForUser ?? (() => Effect.succeed(false)),
        pruneRevoked: Effect.die("unused pruneRevoked"),
      }),
    ),
    Layer.succeed(
      EnvironmentCredentials.EnvironmentCredentials,
      EnvironmentCredentials.EnvironmentCredentials.of({
        create: () => Effect.die("unused create"),
        authenticate: () => Effect.die("unused authenticate"),
        revokeForEnvironmentPublicKey: input?.revokeCredential ?? (() => Effect.succeed(false)),
        pruneRevoked: Effect.die("unused pruneRevoked"),
      }),
    ),
    Layer.succeed(
      ManagedEndpointProvider.ManagedEndpointProvider,
      ManagedEndpointProvider.ManagedEndpointProvider.of({
        provision: input?.provision ?? (() => Effect.die("unused provision")),
        reconcileOrigin: input?.reconcileOrigin ?? (() => Effect.succeed("ready")),
        prepareDeprovision: input?.prepareDeprovision ?? (() => Effect.succeed(null)),
        deprovision: input?.deprovision ?? (() => Effect.succeed(true)),
        release: input?.release ?? (() => Effect.die("unused release")),
      }),
    ),
  );
}

const linkedEnvironmentRecord = {
  environmentId: EnvironmentId.make("environment-1"),
  label: "Environment 1",
  endpoint: {
    httpBaseUrl: "https://environment-1.example.test/",
    wsBaseUrl: "wss://environment-1.example.test/ws",
    providerKind: "cloudflare_tunnel",
  },
  environmentPublicKey: "public-key",
  linkedAt: "2026-07-28T00:00:00.000Z",
} as const;

describe("relay managed tunnel recovery", () => {
  it.effect("binds recovery requests to the host, cloud user, and T3 service origin", () =>
    Effect.gen(function* () {
      const keyPair = NodeCrypto.generateKeyPairSync("ed25519", {
        privateKeyEncoding: { format: "pem", type: "pkcs8" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      });
      const now = yield* DateTime.now;
      const issuedAt = Math.floor(now.epochMilliseconds / 1_000);
      const proof = yield* signRelayJwt({
        privateKey: keyPair.privateKey,
        typ: RELAY_MANAGED_TUNNEL_RECOVERY_TYP,
        payload: {
          iss: "t3-env:environment-1",
          aud: "https://relay.example.test",
          sub: "environment-1",
          jti: "recovery-proof",
          iat: issuedAt,
          exp: issuedAt + 60,
          action: "recover",
          environmentId: "environment-1",
          cloudUserId: "user-1",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        },
      });
      const request = {
        action: "recover" as const,
        proof,
        userId: "user-1",
        environmentId: "environment-1",
        environmentPublicKey: keyPair.publicKey,
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      };

      yield* verifyEnvironmentTunnelRecoveryProof(request);

      const wrongOwner = yield* Effect.flip(
        verifyEnvironmentTunnelRecoveryProof({ ...request, userId: "user-2" }),
      );
      expect(wrongOwner).toMatchObject({ _tag: "Unauthorized" });

      const wrongOrigin = yield* Effect.flip(
        verifyEnvironmentTunnelRecoveryProof({
          ...request,
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 5432 },
        }),
      );
      expect(wrongOrigin).toMatchObject({ _tag: "Unauthorized" });

      const wrongAction = yield* Effect.flip(
        verifyEnvironmentTunnelRecoveryProof({
          action: "register",
          proof,
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: keyPair.publicKey,
          tunnelId: "existing-tunnel",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        }),
      );
      expect(wrongAction).toMatchObject({ _tag: "Unauthorized" });
    }).pipe(
      Effect.provideService(RelayConfiguration.RelayConfiguration, relaySettings),
      Effect.provide(NodeCryptoLayer.layerSignature),
    ),
  );

  it.effect("rejects a signed registration proof for a different origin", () =>
    Effect.gen(function* () {
      const keyPair = NodeCrypto.generateKeyPairSync("ed25519", {
        privateKeyEncoding: { format: "pem", type: "pkcs8" },
        publicKeyEncoding: { format: "pem", type: "spki" },
      });
      const now = yield* DateTime.now;
      const issuedAt = Math.floor(now.epochMilliseconds / 1_000);
      const proof = yield* signRelayJwt({
        privateKey: keyPair.privateKey,
        typ: RELAY_MANAGED_TUNNEL_RECOVERY_TYP,
        payload: {
          iss: "t3-env:environment-1",
          aud: "https://relay.example.test",
          sub: "environment-1",
          jti: "registration-origin-proof",
          iat: issuedAt,
          exp: issuedAt + 60,
          action: "register",
          environmentId: "environment-1",
          cloudUserId: "user-1",
          tunnelId: "existing-tunnel",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        },
      });

      const error = yield* Effect.flip(
        verifyEnvironmentTunnelRecoveryProof({
          action: "register",
          proof,
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: keyPair.publicKey,
          tunnelId: "existing-tunnel",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 5432 },
        }),
      );

      expect(error).toMatchObject({ _tag: "Unauthorized" });
    }).pipe(
      Effect.provideService(RelayConfiguration.RelayConfiguration, relaySettings),
      Effect.provide(NodeCryptoLayer.layerSignature),
    ),
  );

  it.effect("registers recovery for an existing tunnel without provisioning it", () => {
    let recoveryEnabledFor: {
      readonly userId: string;
      readonly environmentId: string;
      readonly tunnelId: string;
      readonly environmentPublicKey: string;
      readonly origin: { readonly localHttpHost: string; readonly localHttpPort: number };
    } | null = null;

    return Effect.gen(function* () {
      expect(
        yield* registerEnvironmentTunnelRecovery({
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "public-key",
          tunnelId: "existing-tunnel",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        }),
      ).toEqual({ status: "ready" });
      expect(recoveryEnabledFor).toEqual({
        userId: "user-1",
        environmentId: "environment-1",
        tunnelId: "existing-tunnel",
        environmentPublicKey: "public-key",
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      });
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerRelayUnlinkTest({
            getForUser: () => Effect.succeed(linkedEnvironmentRecord),
            provision: () => Effect.die("registration must not provision a tunnel"),
          }),
          Layer.mock(ManagedEndpointAllocations.ManagedEndpointAllocations)({
            enableRecovery: (input) =>
              Effect.sync(() => {
                recoveryEnabledFor = input;
                return true;
              }),
          }),
        ),
      ),
    );
  });

  it.effect("requests recovery without enabling a stale tunnel", () => {
    let recoveryEnabled = false;

    return Effect.gen(function* () {
      expect(
        yield* registerEnvironmentTunnelRecovery({
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "public-key",
          tunnelId: "deleted-tunnel",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        }),
      ).toEqual({ status: "recovery_required" });
      expect(recoveryEnabled).toBe(false);
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerRelayUnlinkTest({
            getForUser: () => Effect.succeed(linkedEnvironmentRecord),
            reconcileOrigin: () => Effect.succeed("recovery_required"),
          }),
          Layer.mock(ManagedEndpointAllocations.ManagedEndpointAllocations)({
            enableRecovery: () =>
              Effect.sync(() => {
                recoveryEnabled = true;
                return true;
              }),
          }),
        ),
      ),
    );
  });

  it.effect("rejects recovery registration for a different environment key", () => {
    let recoveryEnabled = false;

    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        registerEnvironmentTunnelRecovery({
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "different-public-key",
          tunnelId: "existing-tunnel",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        }),
      );

      expect(error).toMatchObject({ _tag: "Unauthorized" });
      expect(recoveryEnabled).toBe(false);
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerRelayUnlinkTest({
            getForUser: () => Effect.succeed(linkedEnvironmentRecord),
          }),
          Layer.mock(ManagedEndpointAllocations.ManagedEndpointAllocations)({
            enableRecovery: () =>
              Effect.sync(() => {
                recoveryEnabled = true;
                return true;
              }),
          }),
        ),
      ),
    );
  });

  it.effect("recovers a linked environment and marks its tunnel as recoverable", () => {
    let recoveryEnabledFor: {
      readonly userId: string;
      readonly environmentId: string;
      readonly tunnelId: string;
      readonly environmentPublicKey: string;
    } | null = null;
    const runtime = {
      providerKind: "cloudflare_tunnel" as const,
      connectorToken: "replacement-token",
      tunnelId: "replacement-tunnel",
    };

    return Effect.gen(function* () {
      expect(
        yield* recoverEnvironmentTunnelRecord({
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "public-key",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        }),
      ).toEqual({
        endpoint: linkedEnvironmentRecord.endpoint,
        endpointRuntime: runtime,
      });
      expect(recoveryEnabledFor).toEqual({
        userId: "user-1",
        environmentId: "environment-1",
        tunnelId: "replacement-tunnel",
        environmentPublicKey: "public-key",
        origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      });
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerRelayUnlinkTest({
            getForUser: () => Effect.succeed(linkedEnvironmentRecord),
            provision: () =>
              Effect.succeed({
                endpoint: linkedEnvironmentRecord.endpoint,
                runtime,
              }),
          }),
          Layer.mock(ManagedEndpointAllocations.ManagedEndpointAllocations)({
            enableRecovery: (input) =>
              Effect.sync(() => {
                recoveryEnabledFor = input;
                return true;
              }),
          }),
        ),
      ),
    );
  });

  it.effect("rejects a credential from a different environment owner", () => {
    let provisioned = false;

    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        recoverEnvironmentTunnelRecord({
          userId: "user-1",
          environmentId: "environment-1",
          environmentPublicKey: "different-public-key",
          origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
        }),
      );
      expect(error).toMatchObject({ _tag: "Unauthorized" });
      expect(provisioned).toBe(false);
    }).pipe(
      Effect.provide(
        Layer.merge(
          layerRelayUnlinkTest({
            getForUser: () => Effect.succeed(linkedEnvironmentRecord),
            provision: () =>
              Effect.sync(() => {
                provisioned = true;
                return {
                  endpoint: linkedEnvironmentRecord.endpoint,
                  runtime: { providerKind: "cloudflare_tunnel", connectorToken: "token" },
                };
              }),
          }),
          Layer.mock(ManagedEndpointAllocations.ManagedEndpointAllocations)({
            enableRecovery: () => Effect.die("unused"),
          }),
        ),
      ),
    );
  });
});

describe("relay environment unlink", () => {
  it.effect(
    "drops the unlinked endpoint's held webhooks, even if clearing or teardown fails",
    () => {
      const cleared: Array<string> = [];
      const endpointKey = "0123456789abcdef";
      const unlink = (clearFails: boolean, teardownFails = false) =>
        unlinkEnvironmentRecord({
          userId: "user-1",
          environmentId: "environment-1",
          managedEndpointNamespace: "dev",
        }).pipe(
          Effect.provide(
            layerRelayUnlinkTest({
              getForUser: () => Effect.succeed(linkedEnvironmentRecord),
              revokeForUser: () => Effect.succeed(true),
              prepareDeprovision: () =>
                Effect.succeed({
                  userId: "user-1",
                  environmentId: "environment-1",
                  hostname: "dev-0123456789abcdef.example.test",
                  tunnelId: "tunnel-1",
                  tunnelName: `t3coderelay-managedendpoint-dev-${endpointKey}`,
                  dnsRecordId: "dns-1",
                  readyAt: "2026-07-28T00:00:00.000Z",
                  tunnelReleasedAt: null,
                  origin: null,
                  updatedAt: "2026-07-28T00:00:00.000Z",
                  generation: 1,
                }),
              clearInbox: (input) =>
                clearFails
                  ? Effect.fail(
                      new HookInbox.HookInboxError({
                        operation: "clear",
                        endpointKey: input.endpointKey,
                        cause: new Error("unavailable"),
                      }),
                    )
                  : Effect.sync(() => void cleared.push(input.endpointKey)),
              ...(teardownFails
                ? {
                    deprovision: (input) =>
                      Effect.fail(
                        new ManagedEndpointProvider.ManagedEndpointDeprovisioningFailed({
                          userId: input.userId,
                          environmentId: input.environmentId,
                          stage: "delete-tunnel",
                          cause: new Error("unavailable"),
                        }),
                      ),
                  }
                : {}),
            }),
          ),
        );
      return Effect.gen(function* () {
        expect(yield* unlink(false)).toBe(true);
        expect(cleared).toEqual([endpointKey]);
        expect(yield* unlink(true)).toBe(true);
        // A later link under another key shares the inbox, so it is emptied before teardown can fail.
        yield* unlink(false, true).pipe(Effect.flip);
        expect(cleared).toEqual([endpointKey, endpointKey]);
      });
    },
  );

  it.effect("commits database revocation before deprovisioning the managed endpoint", () => {
    const calls: Array<string> = [];
    const deprovisionTarget = {
      userId: "user-1",
      environmentId: "environment-1",
      hostname: "environment-1.example.test",
      tunnelId: "tunnel-1",
      tunnelName: "environment-1-tunnel",
      dnsRecordId: "dns-1",
      readyAt: "2026-07-28T00:00:00.000Z",
      origin: { localHttpHost: "127.0.0.1", localHttpPort: 3773 },
      updatedAt: "generation-before-unlink",
      generation: 1,
      tunnelReleasedAt: null,
    } satisfies ManagedEndpointProvider.ManagedEndpointDeprovisionTarget;

    return Effect.gen(function* () {
      expect(
        yield* unlinkEnvironmentRecord({
          userId: "user-1",
          environmentId: "environment-1",
        }),
      ).toBe(true);
      expect(calls).toEqual([
        "prepare",
        "lookup",
        "transaction",
        "link",
        "credential",
        "deprovision",
      ]);
    }).pipe(
      Effect.provide(
        layerRelayUnlinkTest({
          withTransaction: (effect) => {
            calls.push("transaction");
            return effect;
          },
          getForUser: () =>
            Effect.sync(() => {
              calls.push("lookup");
              return linkedEnvironmentRecord;
            }),
          revokeForUser: () =>
            Effect.sync(() => {
              calls.push("link");
              return true;
            }),
          revokeCredential: () =>
            Effect.sync(() => {
              calls.push("credential");
              return true;
            }),
          prepareDeprovision: () =>
            Effect.sync(() => {
              calls.push("prepare");
              return deprovisionTarget;
            }),
          deprovision: (request) =>
            Effect.sync(() => {
              expect(request.target).toBe(deprovisionTarget);
              calls.push("deprovision");
              return true;
            }),
        }),
      ),
    );
  });
});

describe("host request creation rate limiting", () => {
  it.effect("rejects rate-limited client IPs before invoking host request creation", () => {
    let createCalls = 0;
    const seenKeys: Array<string> = [];
    const layerHandlers = RelayHttpApi.layerHostEnrollmentApi.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(RelayConfiguration.RelayConfiguration, relaySettings),
          Layer.mock(HostRequests.HostRequests, {
            create: () =>
              Effect.sync(() => {
                createCalls += 1;
                throw new Error("should not reach hostRequests.create");
              }),
          }),
          Layer.succeed(HostRequests.HostRequestRateLimiter, {
            allowCreate: (key) =>
              Effect.sync(() => {
                seenKeys.push(key);
                return false;
              }),
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const app = yield* Effect.acquireRelease(
        Effect.sync(() =>
          HttpRouter.toWebHandler(
            HttpApiBuilder.layer(HttpApi.make("RelayApi").add(RelayApi.groups.hostEnrollment)).pipe(
              Layer.provide(layerHandlers),
              Layer.provide(HttpServer.layerServices),
            ),
            { disableLogger: true },
          ),
        ),
        (app) => Effect.promise(() => app.dispose()),
      );
      const response = yield* Effect.promise(() =>
        app.handler(
          new Request("https://relay.example.test/v1/host-requests", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "cf-connecting-ip": "203.0.113.10",
            },
            body: JSON.stringify({ proof: "unverified-proof" }),
          }),
        ),
      );
      expect(response.status).toBe(429);
      expect(response.headers.get("retry-after")).toBe(
        String(HostRequests.HOST_REQUEST_CREATE_RATE_LIMIT.periodSeconds),
      );
      expect(seenKeys).toEqual(["203.0.113.10"]);
      expect(createCalls).toBe(0);
    }).pipe(Effect.scoped);
  });
});
