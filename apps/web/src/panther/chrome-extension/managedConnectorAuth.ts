import { exchangeRemoteDpopAccessToken } from "@t3tools/client-runtime/authorization";
import { environmentEndpointUrl } from "@t3tools/client-runtime/environment";
import { DpopProof, ManagedRelay } from "@t3tools/client-runtime/relay";
import { AuthOrchestrationOperateScope, type EnvironmentId } from "@t3tools/contracts";
import {
  isPantherManagedHostname,
  RelayAuthInvalidError,
  RelayEnvironmentConnectScope,
  type RelayManagedEndpoint,
  RelayWebClientId,
} from "@t3tools/contracts/relay";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as BrowserDpop from "../../cloud/dpop";
import { resolvePantherConnectUrl } from "../titlecat/connectConfig";
import { getChromeTitlecatAccessToken, getChromeTitlecatSession } from "./chromeTitlecatAccount";
import {
  checkChromeConnectorEndpoint,
  chromeConnectorFailure,
  chromeConnectorFetch,
  chromeConnectorHttpLayer,
  chromeConnectorProof,
  type HasHostPermission,
  readChromeConnectorCatalog,
  requestChromeConnectorSocketUrl,
  runChromeConnectorHttp,
} from "./connectorAuth";

const assertionUrl = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin/api/panther-connect/token`;
const issuer = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin`;
const accountHintKey = "pantherChromeRelayAccount";
const assertionLock = "panther:chrome-relay-assertion";
const accountSubjectPattern = /^titlecat:[1-9]\d*$/;
const requestTimeoutMs = 10_000;
const isAssertion = Schema.is(
  Schema.Struct({
    access_token: Schema.String,
    expires_in: Schema.Int,
    token_type: Schema.Literal("Bearer"),
  }),
);
const isRelayDenied = Schema.is(ManagedRelay.ManagedRelayRequestFailedError);
const isRelayAuthInvalid = Schema.is(RelayAuthInvalidError);
const deviceSignerLayer = DpopProof.layerSigner({
  keyStore: "indexed-db",
  loadOrCreateKey: BrowserDpop.loadOrCreateProofKey(),
}).pipe(Layer.provide(BrowserDpop.layer));

export interface ManagedChromeEnvironment {
  readonly environmentId: EnvironmentId;
  readonly sessionId: string;
  readonly origin: string;
}

let discovered: readonly ManagedChromeEnvironment[] = [];

export function pantherRelayAccountId(assertion: string, audience: string): string {
  const claims = JSON.parse(
    atob(assertion.split(".")[1]!.replaceAll("-", "+").replaceAll("_", "/")),
  ) as { sub?: unknown; iss?: unknown; aud?: unknown; purpose?: unknown };
  if (
    claims.iss !== issuer ||
    claims.aud !== audience ||
    claims.purpose !== "panther-connect" ||
    typeof claims.sub !== "string" ||
    !accountSubjectPattern.test(claims.sub)
  ) {
    throw new Error("TitleCat returned an invalid Panther Connect account.");
  }
  return claims.sub;
}

interface ChromeRelayAccountHint {
  readonly sessionId: string;
  readonly audience: string;
  readonly accountId: string;
  readonly expiresAt: number;
}

function chromeSessionStorage() {
  // Both the side panel and its service worker can warm this account hint.
  return (
    globalThis as {
      readonly chrome?: {
        readonly storage?: {
          readonly session?: {
            get(key: string): Promise<Record<string, unknown>>;
            set(items: Record<string, unknown>): Promise<void>;
          };
        };
      };
    }
  ).chrome?.storage?.session;
}

async function readChromeRelayAccountHint(sessionId: string, audience: string) {
  const stored = await chromeSessionStorage()
    ?.get(accountHintKey)
    .catch(() => undefined);
  const hint = stored?.[accountHintKey];
  if (typeof hint !== "object" || hint === null) return null;
  const candidate = hint as Partial<ChromeRelayAccountHint>;
  return candidate.sessionId === sessionId &&
    candidate.audience === audience &&
    typeof candidate.accountId === "string" &&
    accountSubjectPattern.test(candidate.accountId) &&
    typeof candidate.expiresAt === "number" &&
    candidate.expiresAt > Date.now() &&
    (await getChromeTitlecatSession())?.id === sessionId
    ? candidate.accountId
    : null;
}

function withChromeAssertionLock<A>(signal: AbortSignal | undefined, run: () => Promise<A>) {
  signal?.throwIfAborted();
  return navigator.locks.request(assertionLock, signal ? { signal } : {}, run);
}

export async function resolveChromeRelayAccount(
  sessionId: string,
  audience: string,
  signal?: AbortSignal,
) {
  const cached = await readChromeRelayAccountHint(sessionId, audience);
  signal?.throwIfAborted();
  if (cached) return cached;
  return withChromeAssertionLock(signal, async () => {
    // The background worker may have verified the account while this side panel opened.
    const warmed = await readChromeRelayAccountHint(sessionId, audience);
    signal?.throwIfAborted();
    if (warmed) return warmed;
    const assertion = await fetchChromeManagedRelayAssertion(sessionId, signal);
    return assertion ? pantherRelayAccountId(assertion, audience) : null;
  });
}

export function titlecatManagedEndpointOrigin(endpoint: RelayManagedEndpoint, relayUrl: string) {
  if (!URL.canParse(endpoint.httpBaseUrl) || !URL.canParse(endpoint.wsBaseUrl)) {
    return null;
  }
  const http = new URL(endpoint.httpBaseUrl);
  const socket = new URL(endpoint.wsBaseUrl);
  const expectedHostname =
    endpoint.providerKind === "t3_relay"
      ? isPantherManagedHostname(http.hostname, new URL(relayUrl).hostname)
      : endpoint.providerKind === "cloudflare_tunnel" &&
        /^[a-z0-9][a-z0-9-]*-[a-f0-9]{16}\.titlecat\.com$/.test(http.hostname);
  if (
    http.protocol !== "https:" ||
    socket.protocol !== "wss:" ||
    !expectedHostname ||
    http.port ||
    socket.host !== http.host ||
    http.username ||
    http.password ||
    socket.username ||
    socket.password ||
    http.pathname !== "/" ||
    (socket.pathname !== "/" && socket.pathname !== "/ws") ||
    http.search ||
    http.hash ||
    socket.search ||
    socket.hash
  ) {
    return null;
  }
  return http.origin;
}

async function fetchChromeManagedRelayAssertion(
  expectedSessionId: string,
  signal?: AbortSignal,
  thumbprint?: string,
) {
  signal?.throwIfAborted();
  const accessToken = await getChromeTitlecatAccessToken(expectedSessionId);
  if (!accessToken) return null;

  const request = (token: string) => {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(requestTimeoutMs);
    return chromeConnectorFetch(assertionUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(thumbprint === undefined ? {} : { cnf: { jkt: thumbprint } }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  };
  let response = await request(accessToken);
  if (response.status === 401) {
    const renewed = await getChromeTitlecatAccessToken(expectedSessionId, accessToken);
    if (!renewed) return null;
    response = await request(renewed);
  }
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error("Couldn’t sign in to Panther through TitleCat.");
  const data: unknown = await response.json();
  if (
    !isAssertion(data) ||
    data.access_token.length === 0 ||
    data.expires_in <= 0 ||
    data.expires_in > 300
  ) {
    throw new Error("TitleCat returned an invalid Panther sign-in response.");
  }
  if ((await getChromeTitlecatSession())?.id !== expectedSessionId) return null;
  const relay = resolvePantherConnectUrl();
  if (relay) {
    const audience = new URL(relay).origin;
    const hint = {
      sessionId: expectedSessionId,
      audience,
      accountId: pantherRelayAccountId(data.access_token, audience),
      expiresAt: Date.now() + data.expires_in * 1_000,
    } satisfies ChromeRelayAccountHint;
    await chromeSessionStorage()
      ?.set({ [accountHintKey]: hint })
      .catch(() => undefined);
  }
  const active = await getChromeTitlecatSession();
  signal?.throwIfAborted();
  return active?.id === expectedSessionId ? data.access_token : null;
}

export function getChromeManagedRelayAssertion(expectedSessionId: string, signal?: AbortSignal) {
  return fetchChromeManagedRelayAssertion(expectedSessionId, signal);
}

function runRelay<A, E>(
  relayUrl: string,
  effect: Effect.Effect<A, E, ManagedRelay.ManagedRelayClient>,
  signal?: AbortSignal,
) {
  const layer = ManagedRelay.layer({ relayUrl, clientId: RelayWebClientId }).pipe(
    Layer.provide(Layer.merge(deviceSignerLayer, chromeConnectorHttpLayer)),
  );
  return Effect.runPromise(effect.pipe(Effect.provide(layer)), { signal });
}

export async function listManagedChromeEnvironments(): Promise<
  readonly ManagedChromeEnvironment[]
> {
  const relayUrl = resolvePantherConnectUrl();
  const active = relayUrl ? await getChromeTitlecatSession() : null;
  discovered = discovered.filter(({ sessionId }) => sessionId === active?.id);
  if (!relayUrl || !active) return discovered;

  try {
    const assertion = await withChromeAssertionLock(undefined, () =>
      getChromeManagedRelayAssertion(active.id),
    );
    if (!assertion) {
      discovered = [];
      return discovered;
    }
    const environments = await runRelay(
      relayUrl,
      Effect.flatMap(ManagedRelay.ManagedRelayClient, (relay) =>
        relay.listEnvironments({ clerkToken: assertion }),
      ),
    );
    if ((await getChromeTitlecatSession())?.id !== active.id) {
      discovered = [];
      return discovered;
    }
    discovered = environments.flatMap(({ environmentId, endpoint }) => {
      const origin = titlecatManagedEndpointOrigin(endpoint, relayUrl);
      return origin ? [{ environmentId, origin, sessionId: active.id }] : [];
    });
  } catch (error) {
    if (
      (await getChromeTitlecatSession())?.id !== active.id ||
      (isRelayDenied(error) && isRelayAuthInvalid(error.cause))
    ) {
      discovered = [];
    }
  }
  return discovered;
}

async function requireCurrentManagedEnvironment(expected: ManagedChromeEnvironment) {
  if (
    (await getChromeTitlecatSession())?.id !== expected.sessionId ||
    !discovered.some(
      (environment) =>
        environment.sessionId === expected.sessionId &&
        environment.environmentId === expected.environmentId &&
        environment.origin === expected.origin,
    ) ||
    (await readChromeConnectorCatalog()).excludedEnvironmentIds.has(expected.environmentId)
  ) {
    throw new Error("This Panther environment is no longer connected to your TitleCat account.");
  }
}

export async function mintManagedChromeConnectorSocketUrl(
  environment: ManagedChromeEnvironment,
  hasHostPermission: HasHostPermission,
  signal?: AbortSignal,
) {
  try {
    const relayUrl = resolvePantherConnectUrl();
    if (!relayUrl) throw new Error("Panther Connect is unavailable.");
    await requireCurrentManagedEnvironment(environment);
    signal?.throwIfAborted();
    const address = new URL(environment.origin);
    await checkChromeConnectorEndpoint({ ...environment, address }, hasHostPermission, signal);
    const { key, thumbprint } = await Effect.runPromise(
      Effect.gen(function* () {
        const key = yield* BrowserDpop.loadOrCreateProofKey();
        return { key, thumbprint: yield* DpopProof.thumbprint(key.publicJwk) };
      }).pipe(Effect.provide(BrowserDpop.layer)),
      { signal },
    );
    const assertion = await fetchChromeManagedRelayAssertion(
      environment.sessionId,
      signal,
      thumbprint,
    );
    if (!assertion) throw new Error("Sign in to Panther through TitleCat again.");
    const connected = await runRelay(
      relayUrl,
      Effect.flatMap(ManagedRelay.ManagedRelayClient, (relay) =>
        relay.connectEnvironment({
          clerkToken: assertion,
          environmentId: environment.environmentId,
          scopes: [RelayEnvironmentConnectScope],
        }),
      ),
      signal,
    );
    if (
      connected.environmentId !== environment.environmentId ||
      titlecatManagedEndpointOrigin(connected.endpoint, relayUrl) !== environment.origin
    ) {
      throw new Error("The Panther environment address changed. Chrome will check again.");
    }
    await requireCurrentManagedEnvironment(environment);
    const access = await runChromeConnectorHttp(
      chromeConnectorProof(key, environmentEndpointUrl(address.origin, "/oauth/token")).pipe(
        Effect.flatMap((dpopProof) =>
          exchangeRemoteDpopAccessToken({
            httpBaseUrl: address.origin,
            credential: connected.credential,
            scopes: [AuthOrchestrationOperateScope],
            dpopProof,
          }),
        ),
      ),
      signal,
    );
    if (access.token_type !== "DPoP")
      throw new Error("Panther did not return a device-bound session.");
    await requireCurrentManagedEnvironment(environment);
    const socketUrl = await requestChromeConnectorSocketUrl(
      address,
      access.access_token,
      key,
      signal,
    );
    await requireCurrentManagedEnvironment(environment);
    return socketUrl;
  } catch (error) {
    throw chromeConnectorFailure(error, signal);
  }
}
