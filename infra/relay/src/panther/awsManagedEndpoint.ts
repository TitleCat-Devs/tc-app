// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous HMAC with a constant-time comparison in the Node connector path.
import * as NodeCrypto from "node:crypto";
import {
  isPantherManagedHostname,
  type RelayManagedEndpointOrigin,
} from "@t3tools/contracts/relay";
import { stableStringify } from "@t3tools/shared/relaySigning";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { SqlError } from "effect/sql/SqlError";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import {
  isManagedEndpointHostname,
  managedEndpointForHostname,
  managedEndpointTunnelName,
} from "../deploymentConfig.ts";
import * as Allocations from "../environments/ManagedEndpointAllocations.ts";
import * as Provider from "../environments/ManagedEndpointProvider.ts";
import * as ManagedTunnelLimits from "../environments/ManagedTunnelLimits.ts";
import { relayEnvironmentLinks, relayManagedEndpointAllocations } from "../persistence/schema.ts";

interface EndpointOwner {
  readonly userId: string;
  readonly environmentId: string;
}

interface ConnectorAuthority {
  readonly hostname: string;
  readonly allocationId: string;
}

export class AwsManagedEndpointTransport extends Context.Service<
  AwsManagedEndpointTransport,
  {
    readonly authorizeConnector: (token: string) => Effect.Effect<ConnectorAuthority | null>;
  }
>()("t3code-relay/panther/awsManagedEndpoint/AwsManagedEndpointTransport") {}

const PendingDisconnects = Context.Reference<Array<ConnectorAuthority> | null>(
  "t3code-relay/panther/awsManagedEndpoint/PendingDisconnects",
  { defaultValue: () => null },
);

function assertLoopbackOrigin(owner: EndpointOwner, origin: RelayManagedEndpointOrigin) {
  const hostname = origin.localHttpHost
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/u, "$1");
  if (
    (hostname === "127.0.0.1" || hostname === "::1" || hostname === "localhost") &&
    Number.isInteger(origin.localHttpPort) &&
    origin.localHttpPort >= 1 &&
    origin.localHttpPort <= 65_535
  ) {
    return Effect.void;
  }
  return Effect.fail(
    new Provider.ManagedEndpointOriginNotAllowed({
      ...owner,
      host: origin.localHttpHost,
      port: origin.localHttpPort,
    }),
  );
}

export const layer = (options: {
  readonly disconnect: (hostname: string, allocationId: string) => void;
}) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const config = yield* RelayConfiguration.RelayConfiguration;
      const db = yield* RelayDb.RelayDb;
      const allocations = yield* Allocations.ManagedEndpointAllocations;
      const limits = yield* ManagedTunnelLimits.ManagedTunnelLimits;
      const relayOrigin = new URL(config.relayIssuer);
      const baseDomain =
        config.managedEndpointProviderKind === "t3_relay" &&
        config.managedEndpointBaseDomain === relayOrigin.hostname
          ? relayOrigin.hostname
          : undefined;
      const mintPrivateKey = Redacted.value(config.cloudMintPrivateKey)
        .replaceAll("\\n", "\n")
        .trim();
      const signingKey = NodeCrypto.createHmac("sha256", mintPrivateKey)
        .update("panther-reverse-connector:v1")
        .digest();

      const ownsAllocation = (allocation: Allocations.ManagedEndpointAllocation) =>
        baseDomain !== undefined &&
        isPantherManagedHostname(allocation.hostname, baseDomain) &&
        allocation.dnsRecordId === null &&
        (allocation.tunnelId === null ||
          Allocations.PANTHER_MANAGED_ALLOCATION_ID_PATTERN.test(allocation.tunnelId));

      const disconnect = Effect.fn("relay.panther.disconnect_connector")(function* (
        authority: ConnectorAuthority,
      ) {
        const pending = yield* PendingDisconnects;
        if (pending === null) {
          options.disconnect(authority.hostname, authority.allocationId);
        } else {
          pending.push(authority);
        }
      });

      const signConnector = (
        authority: ConnectorAuthority & EndpointOwner & { readonly environmentPublicKey: string },
      ) =>
        NodeCrypto.createHmac("sha256", signingKey)
          .update(
            stableStringify([
              relayOrigin.origin,
              authority.hostname,
              authority.allocationId,
              authority.userId,
              authority.environmentId,
              authority.environmentPublicKey,
            ]),
          )
          .digest("base64url");

      const transport = AwsManagedEndpointTransport.of({
        authorizeConnector: Effect.fn("relay.panther.authorize_connector")(function* (token) {
          const [version, hostnameLabel, allocationId, signature, extra] = token.split(".", 5);
          if (
            baseDomain === undefined ||
            version !== "p1" ||
            hostnameLabel === undefined ||
            allocationId === undefined ||
            signature === undefined ||
            extra !== undefined ||
            !Allocations.PANTHER_MANAGED_ALLOCATION_ID_PATTERN.test(allocationId) ||
            !/^[a-zA-Z0-9_-]{43}$/.test(signature)
          ) {
            return null;
          }
          const hostname = `${hostnameLabel}.${baseDomain}`;
          if (!isPantherManagedHostname(hostname, baseDomain)) {
            return null;
          }
          const endpoint = managedEndpointForHostname(hostname, "t3_relay");
          const [owner] = yield* db
            .select({
              userId: relayEnvironmentLinks.userId,
              environmentId: relayEnvironmentLinks.environmentId,
              environmentPublicKey: relayEnvironmentLinks.environmentPublicKey,
            })
            .from(relayManagedEndpointAllocations)
            .innerJoin(
              relayEnvironmentLinks,
              and(
                eq(relayEnvironmentLinks.userId, relayManagedEndpointAllocations.userId),
                eq(
                  relayEnvironmentLinks.environmentId,
                  relayManagedEndpointAllocations.environmentId,
                ),
                eq(relayEnvironmentLinks.managedTunnelsEnabled, true),
                eq(relayEnvironmentLinks.endpointProviderKind, endpoint.providerKind),
                eq(relayEnvironmentLinks.endpointHttpBaseUrl, endpoint.httpBaseUrl),
                eq(relayEnvironmentLinks.endpointWsBaseUrl, endpoint.wsBaseUrl),
                isNull(relayEnvironmentLinks.revokedAt),
              ),
            )
            .where(
              and(
                eq(relayManagedEndpointAllocations.hostname, hostname),
                eq(relayManagedEndpointAllocations.tunnelId, allocationId),
                isNotNull(relayManagedEndpointAllocations.readyAt),
                isNull(relayManagedEndpointAllocations.dnsRecordId),
                isNull(relayManagedEndpointAllocations.tunnelReleasedAt),
              ),
            )
            .limit(1)
            .pipe(
              Effect.catch(() =>
                Effect.logWarning("Could not verify Panther reverse connector").pipe(Effect.as([])),
              ),
            );
          if (owner === undefined) {
            return null;
          }
          const expected = signConnector({ hostname, allocationId, ...owner });
          return NodeCrypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
            ? { hostname, allocationId }
            : null;
        }),
      });

      const prepareDeprovision = (owner: EndpointOwner) =>
        allocations.get(owner).pipe(
          Effect.map((allocation) =>
            allocation !== null && ownsAllocation(allocation) ? allocation : null,
          ),
          Effect.mapError(
            (cause) =>
              new Provider.ManagedEndpointDeprovisioningFailed({
                ...owner,
                stage: "load-allocation",
                cause,
              }),
          ),
        );

      const provider = Provider.ManagedEndpointProvider.of({
        // AWS provisioning only writes SQL. Serialize each owner's link and allocation in one transaction.
        withLinkLock: Effect.fn("relay.panther.with_link_lock")(function* <A, E, R>(
          owner: EndpointOwner,
          effect: Effect.Effect<A, E, R>,
        ): Effect.fn.Return<A, E | SqlError, R> {
          const lockKey = stableStringify([
            "panther-managed-endpoint",
            owner.userId,
            owner.environmentId,
          ]);
          const pending: Array<ConnectorAuthority> = [];
          const result = yield* db.$client
            .withTransaction(
              db.$client`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`.pipe(
                Effect.andThen(effect),
              ),
            )
            .pipe(Effect.provideService(PendingDisconnects, pending));
          // Wait for the revocation to commit before closing active connections.
          for (const authority of pending) {
            options.disconnect(authority.hostname, authority.allocationId);
          }
          return result;
        }),
        provision: Effect.fn("relay.panther.provision_endpoint")(function* (input) {
          const owner = { userId: input.userId, environmentId: input.environmentId };
          yield* assertLoopbackOrigin(owner, input.origin);
          const namespace = config.managedEndpointNamespace;
          if (baseDomain === undefined || namespace === undefined) {
            return yield* new Provider.ManagedEndpointProvisioningNotConfigured({
              ...owner,
              missingSettings:
                baseDomain === undefined
                  ? ["managedEndpointBaseDomain"]
                  : ["managedEndpointNamespace"],
            });
          }
          if (input.environmentPublicKey === undefined) {
            return yield* new Provider.ManagedEndpointProvisioningFailed({
              ...owner,
              stage: "get-tunnel-token",
            });
          }
          const digest = NodeCrypto.createHash("sha256")
            .update(
              stableStringify(["panther-managed-hostname:v1", owner.userId, owner.environmentId]),
            )
            .digest("hex");
          const hostnameLabel = `panther-${digest.slice(0, 32)}`;
          const tunnelName = managedEndpointTunnelName(namespace, digest);
          const hostname = `${hostnameLabel}.${baseDomain}`;
          if (!isManagedEndpointHostname(hostname, baseDomain)) {
            return yield* new Provider.ManagedEndpointProvisioningNotConfigured({
              ...owner,
              missingSettings: ["managedEndpointBaseDomain"],
            });
          }
          const allocation = yield* limits
            .withCapacity(owner, allocations.reserve({ ...owner, hostname, tunnelName }))
            .pipe(
              Effect.catchTags({
                ManagedEndpointAllocationPersistenceError: (cause) =>
                  Effect.fail(
                    new Provider.ManagedEndpointProvisioningFailed({
                      ...owner,
                      stage: "reserve-allocation",
                      cause,
                    }),
                  ),
                ManagedTunnelLimitPersistenceError: (cause) =>
                  Effect.fail(
                    new Provider.ManagedEndpointProvisioningFailed({
                      ...owner,
                      stage: "check-tunnel-limit",
                      cause,
                    }),
                  ),
              }),
            );
          if (
            allocation.hostname !== hostname ||
            allocation.tunnelName !== tunnelName ||
            !ownsAllocation(allocation)
          ) {
            return yield* new Provider.ManagedEndpointProvisioningFailed({
              ...owner,
              stage: "verify-endpoint",
              reason: "endpoint-mismatch",
            });
          }

          const allocationId =
            allocation.tunnelId === null || allocation.tunnelReleasedAt !== null
              ? `panther-${NodeCrypto.randomUUID()}`
              : allocation.tunnelId;
          const generation = yield* allocations
            .recordTunnel({ ...owner, tunnelId: allocationId, generation: allocation.generation })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new Provider.ManagedEndpointProvisioningFailed({
                    ...owner,
                    stage: "record-tunnel",
                    cause,
                  }),
              ),
            );
          if (generation === null) {
            return yield* new Provider.ManagedEndpointProvisioningFailed({
              ...owner,
              stage: "record-tunnel",
              reason: "claim-lost",
            });
          }
          const ready = yield* allocations
            .markReady({ ...owner, origin: input.origin, tunnelId: allocationId, generation })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new Provider.ManagedEndpointProvisioningFailed({
                    ...owner,
                    stage: "mark-allocation-ready",
                    cause,
                  }),
              ),
            );
          if (!ready) {
            return yield* new Provider.ManagedEndpointProvisioningFailed({
              ...owner,
              stage: "mark-allocation-ready",
              reason: "claim-lost",
            });
          }
          const signature = signConnector({
            ...owner,
            hostname,
            allocationId,
            environmentPublicKey: input.environmentPublicKey,
          });
          return {
            endpoint: managedEndpointForHostname(hostname, "t3_relay"),
            runtime: {
              providerKind: "t3_relay",
              connectorToken: `p1.${hostnameLabel}.${allocationId}.${signature}`,
              hostname,
              tunnelId: allocationId,
              tunnelName,
            },
          };
        }),
        reconcileOrigin: Effect.fn("relay.panther.reconcile_endpoint")(function* (input) {
          const owner = { userId: input.userId, environmentId: input.environmentId };
          yield* assertLoopbackOrigin(owner, input.origin);
          const allocation = yield* allocations.get(owner).pipe(
            Effect.mapError(
              (cause) =>
                new Provider.ManagedEndpointProvisioningFailed({
                  ...owner,
                  stage: "load-allocation",
                  cause,
                }),
            ),
          );
          if (
            allocation === null ||
            allocation.tunnelId !== input.tunnelId ||
            allocation.tunnelReleasedAt !== null
          ) {
            return "recovery_required";
          }
          const endpoint = Allocations.resolveReadyManagedEndpoint({
            allocation,
            baseDomain,
            providerKind: "t3_relay",
          });
          if (
            endpoint === null ||
            input.endpoint.providerKind !== endpoint.providerKind ||
            input.endpoint.httpBaseUrl !== endpoint.httpBaseUrl ||
            input.endpoint.wsBaseUrl !== endpoint.wsBaseUrl
          ) {
            return "recovery_required";
          }
          const ready = yield* allocations
            .markReady({
              ...owner,
              origin: input.origin,
              tunnelId: input.tunnelId,
              generation: allocation.generation,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new Provider.ManagedEndpointProvisioningFailed({
                    ...owner,
                    stage: "sync-origin",
                    cause,
                  }),
              ),
            );
          return ready ? "ready" : "recovery_required";
        }),
        prepareDeprovision,
        deprovision: Effect.fn("relay.panther.deprovision_endpoint")(function* (input) {
          const owner = { userId: input.userId, environmentId: input.environmentId };
          const target =
            input.target === undefined ? yield* prepareDeprovision(owner) : input.target;
          if (target === null) {
            return true;
          }
          if (
            target.userId !== owner.userId ||
            target.environmentId !== owner.environmentId ||
            !ownsAllocation(target)
          ) {
            return false;
          }
          const removed = yield* allocations
            .removeClaimed({
              ...owner,
              generation: target.generation,
              expectedTunnelId: target.tunnelId,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new Provider.ManagedEndpointDeprovisioningFailed({
                    ...owner,
                    stage: "remove-allocation",
                    cause,
                  }),
              ),
            );
          if (removed && target.tunnelId !== null) {
            yield* disconnect({ hostname: target.hostname, allocationId: target.tunnelId });
          }
          return removed;
        }),
        release: Effect.fn("relay.panther.release_endpoint")(function* (input) {
          const owner = { userId: input.userId, environmentId: input.environmentId };
          const allocation = yield* prepareDeprovision(owner);
          if (allocation === null || allocation.tunnelId === null) {
            return true;
          }
          if (
            (input.expectedTunnelId !== undefined &&
              input.expectedTunnelId !== allocation.tunnelId) ||
            input.expectedInactiveBefore !== undefined ||
            input.expectedStatus !== undefined
          ) {
            return false;
          }
          if (allocation.tunnelReleasedAt !== null) {
            return true;
          }
          const generation = yield* allocations
            .claimRelease({
              ...owner,
              tunnelId: allocation.tunnelId,
              generation: allocation.generation,
              markReleased: true,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new Provider.ManagedEndpointDeprovisioningFailed({
                    ...owner,
                    stage: "claim-release",
                    cause,
                  }),
              ),
            );
          if (generation === null) {
            return false;
          }
          yield* disconnect({ hostname: allocation.hostname, allocationId: allocation.tunnelId });
          return true;
        }),
      });

      return Context.make(Provider.ManagedEndpointProvider, provider).pipe(
        Context.add(AwsManagedEndpointTransport, transport),
      );
    }),
  );
