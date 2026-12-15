import { exchangeRemoteDpopAccessToken } from "@t3tools/client-runtime/authorization";
import {
  credentialConnectionId,
  DPOP_ACCESS_TOKEN_REFRESH_SKEW_MS,
  DpopConnectionCredential,
} from "@t3tools/client-runtime/connection";
import {
  environmentEndpointUrl,
  fetchRemoteEnvironmentDescriptor,
} from "@t3tools/client-runtime/environment";
import type { ConnectionCatalogDocument } from "@t3tools/client-runtime/platform";
import { DpopProof } from "@t3tools/client-runtime/relay";
import {
  executeEnvironmentHttpRequest,
  layerRemoteHttpClient,
  makeEnvironmentHttpApiGroupClient,
  RemoteEnvironmentAuthUndeclaredStatusError,
} from "@t3tools/client-runtime/rpc";
import {
  AuthAccessTokenType,
  EnvironmentAuthInvalidError,
  EnvironmentHttpForbiddenError,
  EnvironmentOperationForbiddenError,
  EnvironmentScopeRequiredError,
  PANTHER_CHROME_SHARE_SOCKET_PATH,
  PANTHER_CHROME_SHARE_TICKET_PATH,
} from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { HttpClient } from "effect/http";

import * as BrowserDpop from "../../cloud/dpop";
import {
  readBrowserConnectionCatalog,
  updateBrowserConnectionCatalog,
} from "../../connection/storage";

const requestTimeoutMs = 10_000;
export const chromeConnectorFetch: typeof fetch = (request, init) =>
  fetch(request, {
    ...init,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
export const chromeConnectorHttpLayer = layerRemoteHttpClient(chromeConnectorFetch);

interface ConnectorEndpoint {
  readonly environmentId: string;
  readonly address: URL;
}

interface PairedRoute extends ConnectorEndpoint {
  readonly routeId: string;
  readonly credentialId: string;
  readonly credential: DpopConnectionCredential;
}

export type HasHostPermission = (originPattern: string) => Promise<boolean>;

class ChromeConnectorAuthError extends Schema.TaggedError<ChromeConnectorAuthError>()(
  "ChromeConnectorAuthError",
  {
    kind: Schema.Literals(["unpaired", "unauthorized", "unavailable"]),
    message: Schema.String,
  },
) {}

const isConnectorError = Schema.is(ChromeConnectorAuthError);
const pairingMissing = () =>
  new ChromeConnectorAuthError({
    kind: "unpaired",
    message: "Pair this Panther environment with Chrome first.",
  });
const pairingRejected = () =>
  new ChromeConnectorAuthError({
    kind: "unauthorized",
    message: "This Panther environment no longer authorizes Chrome access.",
  });
const environmentUnavailable = () =>
  new ChromeConnectorAuthError({
    kind: "unavailable",
    message: "Couldn’t reach this Panther environment.",
  });
const isInvalidAuth = Schema.is(EnvironmentAuthInvalidError);
const isUndeclaredStatus = Schema.is(RemoteEnvironmentAuthUndeclaredStatusError);
const isHttpForbidden = Schema.is(EnvironmentHttpForbiddenError);
const isForbidden = Schema.is(
  Schema.Union([EnvironmentOperationForbiddenError, EnvironmentScopeRequiredError]),
);

function eligibleRoutes(catalog: ConnectionCatalogDocument) {
  const targets = new Set(
    catalog.targets.flatMap((target) =>
      target._tag === "BearerConnectionTarget" ? [target.connectionId] : [],
    ),
  );
  const profiles = new Map(catalog.profiles.map((profile) => [profile.connectionId, profile]));
  const credentials = new Map(
    catalog.credentials.map(({ connectionId, credential }) => [connectionId, credential]),
  );
  const disabled = new Set([
    ...catalog.disabledEnvironmentIds,
    ...(catalog.removedEnvironmentIds ?? []),
  ]);
  const routes: PairedRoute[] = [];
  for (const target of catalog.targets) {
    if (target._tag !== "BearerConnectionTarget" || disabled.has(target.environmentId)) continue;
    const routeId = target.connectionId;
    const credentialId = credentialConnectionId(routeId);
    const profile = profiles.get(routeId);
    const paired = profiles.get(credentialId);
    const credential = credentials.get(credentialId);
    if (
      profile?._tag !== "BearerConnectionProfile" ||
      profile.environmentId !== target.environmentId ||
      profile.authorization === "t3-connect" ||
      paired?._tag !== "BearerConnectionProfile" ||
      paired.environmentId !== target.environmentId ||
      paired.authorization === "t3-connect" ||
      !targets.has(credentialId) ||
      credential?._tag !== "DpopConnectionCredential" ||
      !URL.canParse(profile.httpBaseUrl) ||
      !URL.canParse(paired.httpBaseUrl)
    ) {
      continue;
    }
    const address = new URL(profile.httpBaseUrl);
    const pairedAddress = new URL(paired.httpBaseUrl);
    if (
      address.username ||
      address.password ||
      (address.protocol !== "https:" &&
        !(
          address.protocol === "http:" &&
          isLocalLoopbackHost(address.hostname) &&
          pairedAddress.origin === address.origin
        ))
    ) {
      continue;
    }
    routes.push({
      environmentId: target.environmentId,
      routeId,
      credentialId,
      address,
      credential,
    });
  }
  return routes;
}

function currentRoute(catalog: ConnectionCatalogDocument, expected: PairedRoute) {
  return eligibleRoutes(catalog).find(
    (route) =>
      route.environmentId === expected.environmentId &&
      route.routeId === expected.routeId &&
      route.credentialId === expected.credentialId &&
      route.address.origin === expected.address.origin,
  );
}

async function readCatalog(signal?: AbortSignal) {
  return Effect.runPromise(readBrowserConnectionCatalog, { signal }).catch(() => {
    signal?.throwIfAborted();
    throw environmentUnavailable();
  });
}

export async function readChromeConnectorCatalog() {
  const catalog = await readCatalog();
  return {
    directEnvironmentIds: Array.from(
      new Set(eligibleRoutes(catalog).map(({ environmentId }) => environmentId)),
    ),
    excludedEnvironmentIds: new Set([
      ...catalog.disabledEnvironmentIds,
      ...(catalog.removedEnvironmentIds ?? []),
    ]),
  };
}

export const runChromeConnectorHttp = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  signal?: AbortSignal,
) => Effect.runPromise(effect.pipe(Effect.provide(chromeConnectorHttpLayer)), { signal });

export async function checkChromeConnectorEndpoint(
  route: ConnectorEndpoint,
  hasHostPermission: HasHostPermission,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!(await hasHostPermission(`${route.address.protocol}//${route.address.hostname}/*`))) {
    throw new ChromeConnectorAuthError({
      kind: "unavailable",
      message: "Allow Chrome to reach this Panther environment.",
    });
  }
  const descriptor = await runChromeConnectorHttp(
    fetchRemoteEnvironmentDescriptor({
      httpBaseUrl: route.address.origin,
      timeoutMs: requestTimeoutMs,
    }),
    signal,
  );
  if (descriptor.environmentId !== route.environmentId) {
    throw new ChromeConnectorAuthError({
      kind: "unavailable",
      message: "This address belongs to a different Panther environment.",
    });
  }
}

async function storedProofKey(signal?: AbortSignal) {
  const key = await Effect.runPromise(
    BrowserDpop.loadStoredProofKey().pipe(Effect.provide(BrowserDpop.layer)),
    { signal },
  );
  if (key === null) throw pairingRejected();
  return key;
}

export function chromeConnectorProof(
  key: DpopProof.DpopProofKey,
  url: string,
  accessToken?: string,
) {
  return DpopProof.createProof({ method: "POST", url, key, accessToken }).pipe(
    Effect.provide(BrowserDpop.layer),
  );
}

function needsRenewal(credential: DpopConnectionCredential, rejectedToken?: string) {
  return (
    credential.accessToken === rejectedToken ||
    credential.expiresAtEpochMs <= Date.now() + DPOP_ACCESS_TOKEN_REFRESH_SKEW_MS
  );
}

async function renewCredential(
  expected: PairedRoute,
  key: DpopProof.DpopProofKey,
  signal?: AbortSignal,
  rejectedToken?: string,
) {
  const route = currentRoute(await readCatalog(signal), expected);
  if (!route) throw pairingMissing();
  if (!needsRenewal(route.credential, rejectedToken)) return route;

  const httpBaseUrl = route.address.origin;
  const access = await runChromeConnectorHttp(
    chromeConnectorProof(key, environmentEndpointUrl(httpBaseUrl, "/oauth/token")).pipe(
      Effect.flatMap((dpopProof) =>
        exchangeRemoteDpopAccessToken({
          httpBaseUrl,
          credential: route.credential.accessToken,
          credentialType: AuthAccessTokenType,
          dpopProof,
          timeoutMs: requestTimeoutMs,
        }),
      ),
    ),
    signal,
  );
  if (access.token_type !== "DPoP" || access.expires_in <= 0) throw pairingRejected();

  const credential = new DpopConnectionCredential({
    accessToken: access.access_token,
    expiresAtEpochMs: Date.now() + access.expires_in * 1_000,
  });
  const catalog = await Effect.runPromise(
    updateBrowserConnectionCatalog((catalog) => {
      const current = currentRoute(catalog, route);
      if (current?.credential.accessToken !== route.credential.accessToken) return catalog;
      return {
        ...catalog,
        credentials: catalog.credentials.map((stored) =>
          stored.connectionId === route.credentialId ? { ...stored, credential } : stored,
        ),
      };
    }),
    { signal },
  );
  const updated = currentRoute(catalog, route);
  if (!updated) throw pairingMissing();
  return updated;
}

export async function requestChromeConnectorSocketUrl(
  address: URL,
  accessToken: string,
  key: DpopProof.DpopProofKey,
  signal?: AbortSignal,
) {
  const httpBaseUrl = address.origin;
  const url = environmentEndpointUrl(httpBaseUrl, PANTHER_CHROME_SHARE_TICKET_PATH);
  const { ticket } = await runChromeConnectorHttp(
    Effect.gen(function* () {
      const dpop = yield* chromeConnectorProof(key, url, accessToken);
      const client = yield* makeEnvironmentHttpApiGroupClient(httpBaseUrl, "pantherChromeShare");
      const response = yield* executeEnvironmentHttpRequest(
        url,
        requestTimeoutMs,
        client
          .ticket({ headers: { authorization: `DPoP ${accessToken}`, dpop }, payload: {} })
          .pipe(
            Effect.catchTags({
              EnvironmentHttpForbiddenError: (error) => Effect.succeed(error),
            }),
          ),
      );
      return yield* isHttpForbidden(response) ? Effect.fail(response) : Effect.succeed(response);
    }),
    signal,
  );
  const socket = new URL(PANTHER_CHROME_SHARE_SOCKET_PATH, address);
  socket.protocol = socket.protocol === "https:" ? "wss:" : "ws:";
  socket.searchParams.set("wsTicket", Redacted.value(ticket));
  return socket.href;
}

export function chromeConnectorFailure(cause: unknown, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (isConnectorError(cause)) return cause;
  if (
    isInvalidAuth(cause) ||
    isHttpForbidden(cause) ||
    isForbidden(cause) ||
    (isUndeclaredStatus(cause) && (cause.status === 401 || cause.status === 403))
  ) {
    return pairingRejected();
  }
  return environmentUnavailable();
}

export async function mintChromeConnectorSocketUrl(
  environmentId: string,
  hasHostPermission: HasHostPermission,
  signal?: AbortSignal,
) {
  const routes = eligibleRoutes(await readCatalog(signal)).filter(
    (route) => route.environmentId === environmentId,
  );
  if (routes.length === 0) throw pairingMissing();
  let failure: ChromeConnectorAuthError | undefined;
  for (const route of routes) {
    try {
      await checkChromeConnectorEndpoint(route, hasHostPermission, signal);
      const key = await storedProofKey(signal);
      let current = await renewCredential(route, key, signal);
      const url = await requestChromeConnectorSocketUrl(
        current.address,
        current.credential.accessToken,
        key,
        signal,
      ).catch((cause) => {
        if (
          !isInvalidAuth(cause) ||
          cause.reason !== "invalid_credential" ||
          cause.credentialFailureReason === "session_revoked" ||
          cause.dpopFailureReason !== undefined
        ) {
          throw cause;
        }
        return null;
      });
      if (!url) current = await renewCredential(route, key, signal, current.credential.accessToken);
      const socketUrl =
        url ??
        (await requestChromeConnectorSocketUrl(
          current.address,
          current.credential.accessToken,
          key,
          signal,
        ));
      const latest = currentRoute(await readCatalog(signal), current);
      if (!latest || latest.credential.accessToken !== current.credential.accessToken) {
        throw pairingMissing();
      }
      return socketUrl;
    } catch (cause) {
      failure = chromeConnectorFailure(cause, signal);
    }
  }
  throw failure ?? environmentUnavailable();
}

export async function renewChromeConnectorCredentialIfNeeded(
  environmentId: string,
  activeWebSocketOrigin: string,
  hasHostPermission: HasHostPermission,
  signal?: AbortSignal,
) {
  try {
    const address = new URL(activeWebSocketOrigin);
    address.protocol = address.protocol === "wss:" ? "https:" : "http:";
    const route = eligibleRoutes(await readCatalog(signal)).find(
      (route) => route.environmentId === environmentId && route.address.origin === address.origin,
    );
    if (!route) throw pairingMissing();
    if (!needsRenewal(route.credential)) return;
    await checkChromeConnectorEndpoint(route, hasHostPermission, signal);
    await renewCredential(route, await storedProofKey(signal), signal);
  } catch (cause) {
    throw chromeConnectorFailure(cause, signal);
  }
}
