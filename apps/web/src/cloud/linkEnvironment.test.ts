import {
  type DesktopBridge,
  EnvironmentId,
  type RelayClientInstallProgressEvent,
  type RelayClientStatus,
  WS_METHODS,
} from "@t3tools/contracts";
import { RelayWebClientId } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { HttpClient } from "effect/http";
import { afterEach, beforeEach, vi } from "vite-plus/test";
import {
  AVAILABLE_CONNECTION_STATE,
  type PreparedConnection,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  EnvironmentSupervisor,
} from "@t3tools/client-runtime/connection";
import { type RpcSession } from "@t3tools/client-runtime/rpc";
import { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import { __resetDesktopPrimaryAuthForTests } from "../environments/primary/desktopAuth";

import { linkEnvironmentToCloud, readCloudLinkState } from "./linkEnvironment";

const TARGET = {
  environmentId: "environment-1",
  label: "Desktop",
  httpBaseUrl: "http://127.0.0.1:3000",
  wsBaseUrl: "ws://127.0.0.1:3000",
};

const SAVED_SERVICE_TARGET = {
  environmentId: "saved-service",
  label: "Service",
  httpBaseUrl: "http://127.0.0.1:3773",
  wsBaseUrl: "ws://127.0.0.1:3773",
};

const relayClientInstallDialog = vi.hoisted(() => ({
  requestConfirmation: vi.fn(),
  reportProgress: vi.fn(),
  finish: vi.fn(),
}));

vi.mock("./relayClientInstallDialog", () => ({
  requestRelayClientInstallConfirmation: relayClientInstallDialog.requestConfirmation,
  reportRelayClientInstallProgress: relayClientInstallDialog.reportProgress,
  finishRelayClientInstall: relayClientInstallDialog.finish,
}));

const createProof = vi.fn(() => Effect.succeed("dpop-proof"));
const layerDpopSigner = Layer.succeed(
  ManagedRelay.ManagedRelayDpopSigner,
  ManagedRelay.ManagedRelayDpopSigner.of({
    thumbprint: Effect.succeed("thumbprint"),
    createProof,
  }),
);

function layerRelay() {
  const layerHttp = layerRemoteHttpClient(globalThis.fetch);
  return Layer.mergeAll(
    layerHttp,
    ManagedRelay.layer({
      relayUrl: "https://relay.example.test",
      clientId: RelayWebClientId,
    }).pipe(Layer.provideMerge(layerDpopSigner), Layer.provide(layerHttp)),
  );
}

function layerRegistry(options?: {
  readonly status?: RelayClientStatus;
  readonly installEvents?: ReadonlyArray<RelayClientInstallProgressEvent>;
}) {
  return Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const client = {
        [WS_METHODS.cloudGetRelayClientStatus]: () =>
          Effect.succeed(options?.status ?? { status: "available", version: "2026.6.0" }),
        [WS_METHODS.cloudInstallRelayClient]: () =>
          Stream.fromIterable(options?.installEvents ?? []),
      } as unknown as RpcSession["client"];
      const session: RpcSession = {
        client,
        initialConfig: Effect.never,
        subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
        ready: Effect.void,
        probe: Effect.void,
        inboundFrames: Effect.succeed(0),
        awaitingReply: Effect.succeed(false),
        closed: Effect.never,
      };
      const makeSupervisor = Effect.fn(function* (prepared: Option.Option<PreparedConnection>) {
        return EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: new PrimaryConnectionTarget({
            environmentId: EnvironmentId.make(TARGET.environmentId),
            label: TARGET.label,
            httpBaseUrl: TARGET.httpBaseUrl,
            wsBaseUrl: TARGET.wsBaseUrl,
          }),
          state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
          session: yield* SubscriptionRef.make(Option.some(session)),
          prepared: yield* SubscriptionRef.make(prepared),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
      });
      const supervisors = new Map([
        [
          TARGET.environmentId,
          yield* makeSupervisor(
            Option.some({
              environmentId: EnvironmentId.make(TARGET.environmentId),
              label: TARGET.label,
              httpBaseUrl: TARGET.httpBaseUrl,
              socketUrl: `${TARGET.wsBaseUrl}/ws`,
              httpAuthorization: { _tag: "Bearer", token: "desktop-bearer-token" },
              target: new PrimaryConnectionTarget({
                environmentId: EnvironmentId.make(TARGET.environmentId),
                label: TARGET.label,
                httpBaseUrl: TARGET.httpBaseUrl,
                wsBaseUrl: TARGET.wsBaseUrl,
              }),
            }),
          ),
        ],
        [
          SAVED_SERVICE_TARGET.environmentId,
          yield* makeSupervisor(
            Option.some({
              environmentId: EnvironmentId.make(SAVED_SERVICE_TARGET.environmentId),
              label: SAVED_SERVICE_TARGET.label,
              httpBaseUrl: SAVED_SERVICE_TARGET.httpBaseUrl,
              socketUrl: `${SAVED_SERVICE_TARGET.wsBaseUrl}/ws`,
              httpAuthorization: { _tag: "Bearer", token: "saved-service-token" },
              target: new BearerConnectionTarget({
                environmentId: EnvironmentId.make(SAVED_SERVICE_TARGET.environmentId),
                label: SAVED_SERVICE_TARGET.label,
                connectionId: "saved-service-connection",
              }),
            }),
          ),
        ],
      ]);
      const supervisorFor = (environmentId: EnvironmentId) => supervisors.get(environmentId)!;
      const registry = {
        run: <A, E, R>(environmentId: EnvironmentId, effect: Effect.Effect<A, E, R>) =>
          Effect.provideService(
            effect,
            EnvironmentSupervisor.EnvironmentSupervisor,
            supervisorFor(environmentId),
          ),
        runStream: <A, E, R>(environmentId: EnvironmentId, stream: Stream.Stream<A, E, R>) =>
          Stream.provideService(
            stream,
            EnvironmentSupervisor.EnvironmentSupervisor,
            supervisorFor(environmentId),
          ),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"];
      return EnvironmentRegistry.EnvironmentRegistry.of(registry);
    }),
  );
}

function layerServices(options?: Parameters<typeof layerRegistry>[0]) {
  return Layer.mergeAll(layerRelay(), layerRegistry(options));
}

function withServices<A, E>(
  effect: Effect.Effect<
    A,
    E,
    | HttpClient.HttpClient
    | ManagedRelay.ManagedRelayClient
    | EnvironmentRegistry.EnvironmentRegistry
  >,
  options?: Parameters<typeof layerRegistry>[0],
) {
  return effect.pipe(Effect.provide(layerServices(options)));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
  relayClientInstallDialog.requestConfirmation.mockResolvedValue(true);
});

afterEach(() => {
  __resetDesktopPrimaryAuthForTests();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("web cloud link environment client", () => {
  it.effect("reads link state from the chosen environment with its own credentials", () =>
    Effect.gen(function* () {
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({
          linked: true,
          cloudUserId: "user-1",
          relayUrl: "https://relay.example.test",
          relayIssuer: "https://relay.example.test",
          managedTunnelActive: true,
          publishAgentActivity: false,
        }),
      );
      vi.stubGlobal("fetch", fetchMock);
      vi.stubGlobal("window", {
        location: { origin: "t3code://app" },
        desktopBridge: {
          getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
        } as unknown as DesktopBridge,
      });

      for (const [target, token] of [
        [TARGET, "desktop-bearer-token"],
        [SAVED_SERVICE_TARGET, "saved-service-token"],
      ] as const) {
        fetchMock.mockClear();
        yield* withServices(
          readCloudLinkState({
            target: { environmentId: EnvironmentId.make(target.environmentId) },
          }),
        );

        const [input, init] = fetchMock.mock.calls[0]!;
        const request = new Request(input, init);
        expect(new URL(request.url).origin).toBe(target.httpBaseUrl);
        expect(request.credentials).not.toBe("include");
        expect(request.headers.get("authorization")).toBe(`Bearer ${token}`);
      }
    }),
  );

  it.effect.each(["cloudflare_tunnel", "t3_relay"] as const)(
    "enrolls the local host with separate relay and host credentials using %s",
    (providerKind) =>
      Effect.gen(function* () {
        const relayUrl = "https://relay.example.test";
        const accountId = "titlecat:42";
        const endpointRuntime = { providerKind, connectorToken: "connector" };
        const linkPreferences = {
          notificationsEnabled: false,
          liveActivitiesEnabled: false,
          managedTunnelsEnabled: true,
        };
        const calls: Array<{ url: string; authorization: string | null; body: unknown }> = [];
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          calls.push({
            url: request.url,
            authorization: request.headers.get("authorization"),
            body: request.body && (await request.json()),
          });
          switch (request.url) {
            case `${TARGET.httpBaseUrl}/api/connect/link-state`:
              return Response.json({
                linked: false,
                cloudUserId: null,
                relayUrl: null,
                relayIssuer: null,
                publishAgentActivity: false,
                linkableHere: true,
              });
            case `${relayUrl}/v1/client/environment-link-challenges`:
              return Response.json({
                challenge: "challenge",
                expiresAt: "2026-07-01",
                ...(providerKind === "t3_relay"
                  ? { managedEndpointProviderKind: providerKind }
                  : {}),
              });
            case `${TARGET.httpBaseUrl}/api/connect/link-proof`:
              return Response.json("signed-proof");
            case `${relayUrl}/v1/client/environment-links`:
              return Response.json({
                ok: true,
                cloudUserId: accountId,
                environmentId: TARGET.environmentId,
                endpoint: {
                  httpBaseUrl: "https://host.relay.example.test",
                  wsBaseUrl: "wss://host.relay.example.test",
                  providerKind,
                },
                endpointRuntime,
                relayIssuer: relayUrl,
                environmentCredential: "relay-equipment-credential",
                cloudMintPublicKey: "mint-public-key",
              });
            case `${TARGET.httpBaseUrl}/api/connect/relay-config`:
              return Response.json({ ok: true, endpointRuntimeStatus: { status: "running" } });
            default:
              return new Response(null, { status: 404 });
          }
        });
        vi.stubGlobal("window", {
          location: { origin: "t3code://app" },
          desktopBridge: {
            getLocalEnvironmentBearerToken: vi.fn().mockResolvedValue("desktop-bearer-token"),
          } as unknown as DesktopBridge,
        });

        yield* withServices(
          linkEnvironmentToCloud({
            target: { environmentId: EnvironmentId.make(TARGET.environmentId) },
            clerkToken: "titlecat-assertion",
            automatic: {
              relayUrl,
              accountId,
              isCurrent: () => true,
              canLink: (state) => !state.linked,
            },
          }),
          providerKind === "cloudflare_tunnel"
            ? {
                status: { status: "missing", version: "2026.6.0" },
                installEvents: [
                  {
                    type: "complete",
                    status: {
                      status: "available",
                      executablePath: "/bin/cloudflared",
                      source: "managed",
                      version: "2026.6.0",
                    },
                  },
                ],
              }
            : {
                status: {
                  status: "unsupported",
                  platform: "darwin",
                  arch: "arm64",
                  version: "2026.6.0",
                },
              },
        );

        expect(relayClientInstallDialog.requestConfirmation).not.toHaveBeenCalled();
        expect(relayClientInstallDialog.reportProgress).not.toHaveBeenCalled();
        expect(relayClientInstallDialog.finish).not.toHaveBeenCalled();
        const stateCheck = {
          url: `${TARGET.httpBaseUrl}/api/connect/link-state`,
          authorization: "Bearer desktop-bearer-token",
          body: null,
        };
        expect(calls).toEqual([
          stateCheck,
          {
            url: `${relayUrl}/v1/client/environment-link-challenges`,
            authorization: "Bearer titlecat-assertion",
            body: linkPreferences,
          },
          {
            url: `${TARGET.httpBaseUrl}/api/connect/link-proof`,
            authorization: "Bearer desktop-bearer-token",
            body: expect.objectContaining({
              challenge: "challenge",
              relayIssuer: relayUrl,
              endpoint: expect.objectContaining({ providerKind }),
            }),
          },
          {
            url: `${relayUrl}/v1/client/environment-links`,
            authorization: "Bearer titlecat-assertion",
            body: { ...linkPreferences, proof: "signed-proof" },
          },
          stateCheck,
          {
            url: `${TARGET.httpBaseUrl}/api/connect/relay-config`,
            authorization: "Bearer desktop-bearer-token",
            body: expect.objectContaining({ cloudUserId: accountId, endpointRuntime }),
          },
        ]);
      }),
  );
});
