// TitleCat Admin client: OAuth (PKCE + dynamic registration) and JSON endpoints on the
// TitleCat Admin server, which also proxies each employee's own Gmail, Calendar and Slack.

import { TITLECAT_ADMIN_HOSTNAME, TITLECAT_CALLBACK_PATH } from "@t3tools/shared/forkBrand";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  getChromeTitlecatAccessToken,
  getChromeTitlecatSession,
  subscribeChromeTitlecatSession,
} from "../chrome-extension/chromeTitlecatAccount";
import { chromeItemLinksPath } from "../chrome-extension/webItems";
import { isChromeSidePanel } from "../chrome-extension/runtime";
import { recordLocator } from "../records/recordLinks";
import { isRejectedTitlecatGrant, titlecatWorkspaceScope as SCOPE } from "./workspaceOAuth";

const TITLECAT_ADMIN_URL = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin`;
const ADMIN_BASE_URL =
  import.meta.env.VITE_TITLECAT_ADMIN_URL?.replace(/\/$/, "") ?? TITLECAT_ADMIN_URL;
const RESOURCE = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin/mcp`;
const STORAGE_KEY = "panther:titlecat-auth";
const PENDING_KEY = "panther:titlecat-auth-pending";
const AGENT_CONSENT_KEY = "panther:titlecat-agent-consent";

export function withdrawPendingAgentConsent() {
  localStorage.removeItem(AGENT_CONSENT_KEY);
}

interface StoredAuth {
  readonly clientId: string;
  readonly redirectUri: string;
  /** Scope the client was registered with; the server rejects broader scopes for an old client. */
  readonly scope?: string;
  readonly sessionId?: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
}

interface PendingAuth {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly sessionId: string | null;
  readonly state: string;
  readonly verifier: string;
  readonly returnTo?: string;
}

const SIGN_IN_REQUIRED = "titlecat-sign-in-required";

function signInRequired() {
  return new Error("Sign in with TitleCat to load this view.", { cause: SIGN_IN_REQUIRED });
}

export function isTitlecatSignInRequired(error: unknown) {
  return error instanceof Error && error.cause === SIGN_IN_REQUIRED;
}

function readJson<A>(storage: Storage, key: string): A | null {
  try {
    const raw = storage.getItem(key);
    return raw === null ? null : (JSON.parse(raw) as A);
  } catch {
    return null;
  }
}

function writeAuth(auth: StoredAuth) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
}

type AuthListener = (agentTools?: boolean) => void;
const authListeners = new Set<AuthListener>();

function notifyAuthChanged(agentTools = false) {
  for (const listener of authListeners) listener(agentTools);
}

const chromePanel = isChromeSidePanel();
const requestBaseUrl = chromePanel ? TITLECAT_ADMIN_URL : ADMIN_BASE_URL;
let chromeSession: Awaited<ReturnType<typeof getChromeTitlecatSession>> | undefined;

export function isTitlecatAuthReady() {
  return !chromePanel || chromeSession !== undefined;
}

export const titlecatAuthReady = chromePanel
  ? new Promise<void>((ready) => {
      let generation = 0;
      const refresh = async () => {
        const current = ++generation;
        const session = await getChromeTitlecatSession().catch(() => null);
        if (current !== generation) return;
        const previous = titlecatSessionId();
        chromeSession = session;
        ready();
        if (titlecatSessionId() !== previous) notifyAuthChanged();
      };
      subscribeChromeTitlecatSession(() => void refresh());
      void refresh();
    })
  : Promise.resolve();

/** Stable through token rotation. A fresh interactive login invalidates queued work and cached data. */
export function titlecatSessionId(): string | null {
  if (chromePanel) return chromeSession?.records ? chromeSession.id : null;
  const auth = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  if (typeof auth?.accessToken !== "string" || !auth.accessToken.trim()) return null;
  const session = auth.sessionId ?? auth.clientId;
  return typeof session === "string" && session.trim() ? session : null;
}

function checkSession(sessionId: string | null): asserts sessionId is string {
  if (!sessionId || sessionId !== titlecatSessionId()) throw signInRequired();
}

/** Whether this renderer holds a full TitleCat workspace session. */
export function isTitlecatSignedIn() {
  return chromePanel ? chromeSession?.workspace === true : titlecatSessionId() !== null;
}

/** Calls `listener` when this tab, or another tab of the same origin, signs in or out. */
export function subscribeTitlecatAuth(listener: AuthListener) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  authListeners.add(listener);
  if (!chromePanel) window.addEventListener("storage", onStorage);
  return () => {
    authListeners.delete(listener);
    if (!chromePanel) window.removeEventListener("storage", onStorage);
  };
}

/** Drops the tokens but keeps the client registration, so signing in again does not register anew. */
function clearTokens(expectedToken?: string) {
  const auth = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  if (expectedToken !== undefined && expectedToken !== auth?.accessToken) return;
  if (auth?.accessToken === undefined && auth?.refreshToken === undefined) return;
  writeAuth({
    clientId: auth.clientId,
    redirectUri: auth.redirectUri,
    ...(auth.scope === undefined ? {} : { scope: auth.scope }),
  });
  notifyAuthChanged();
}

/** An in-app path to return to after sign-in; anything else falls back to Home. */
function titlecatReturnPath(value: string | undefined) {
  return value?.startsWith("/") &&
    !value.startsWith("//") &&
    !value.startsWith(TITLECAT_CALLBACK_PATH)
    ? value
    : "/home";
}

function base64Url(bytes: ArrayBuffer | Uint8Array) {
  const array = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...array))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function randomToken() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function registerClient(redirectUri: string): Promise<StoredAuth> {
  const response = await fetch(`${ADMIN_BASE_URL}/register`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Panther",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPE,
    }),
  });
  if (!response.ok) {
    throw new Error(`TitleCat client registration failed (${response.status}).`);
  }
  const body = (await response.json()) as { client_id: string };
  return { clientId: body.client_id, redirectUri, scope: SCOPE };
}

/**
 * Opens TitleCat's sign-in page, which returns to TITLECAT_CALLBACK_PATH and then `returnTo`.
 * The web app navigates there; the desktop app opens it in the system browser, which hands the
 * result back through the `panther://app/titlecat-callback` deep link.
 */
export async function startTitlecatSignIn(returnTo?: string, agentTools = false) {
  const redirectUri = `${window.location.origin}${TITLECAT_CALLBACK_PATH}`;
  const sessionId = titlecatSessionId();
  // Only the latest attempt across windows may switch the workspace. Its verifier stays in the initiating tab.
  const state = randomToken();
  localStorage.setItem(PENDING_KEY, state);
  if (agentTools && window.desktopBridge) localStorage.setItem(AGENT_CONSENT_KEY, state);
  else withdrawPendingAgentConsent();
  const existing = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  const auth =
    existing?.redirectUri === redirectUri && existing.scope === SCOPE
      ? existing
      : await registerClient(redirectUri);
  const verifier = randomToken();
  const challenge = base64Url(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  const pending: PendingAuth = {
    clientId: auth.clientId,
    redirectUri,
    sessionId,
    state,
    verifier,
    returnTo: titlecatReturnPath(returnTo),
  };
  if (!isLatestAttempt(pending)) throw signInRequired();
  sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));

  const url = new URL(`${ADMIN_BASE_URL}/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: auth.clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: pending.state,
    scope: SCOPE,
    resource: RESOURCE,
  }).toString();
  if (window.desktopBridge) {
    try {
      if ((await window.desktopBridge.openExternal(url.toString())) === false) {
        throw new Error("Couldn’t open your browser for TitleCat sign-in.");
      }
    } catch (error) {
      retireAttempt(state);
      throw error;
    }
    return "external" as const;
  }
  window.location.assign(url.toString());
  return "redirected" as const;
}

// A late browser launch failure must not cancel a newer login in this or another window.
function retireAttempt(state: string) {
  if (readJson<PendingAuth>(sessionStorage, PENDING_KEY)?.state === state)
    sessionStorage.removeItem(PENDING_KEY);
  if (localStorage.getItem(PENDING_KEY) === state) localStorage.removeItem(PENDING_KEY);
  const approved = localStorage.getItem(AGENT_CONSENT_KEY) === state;
  if (approved) withdrawPendingAgentConsent();
  return approved;
}

function isLatestAttempt(pending: PendingAuth) {
  return (
    localStorage.getItem(PENDING_KEY) === pending.state &&
    pending.sessionId === titlecatSessionId() &&
    pending.redirectUri === `${window.location.origin}${TITLECAT_CALLBACK_PATH}`
  );
}

// Revoking the login also retires its pending codes and linked gateway credentials.
async function revokeLogin(auth: StoredAuth | null, onLinked?: () => void) {
  const token = auth?.refreshToken || auth?.accessToken;
  if (!auth || !token) return true;
  if (onLinked && auth.accessToken) {
    // The local session is already cleared. Only a verified linked grant can clear a gateway login.
    try {
      const status = await fetch(`${ADMIN_BASE_URL}/api/agent-tools`, {
        headers: { Authorization: `Bearer ${auth.accessToken}` },
        redirect: "error",
        signal: AbortSignal.timeout(3_000),
      });
      if (status.ok && (await status.json()).connected === true) onLinked();
    } catch {
      // Always revoke the parent grant, even when the status lookup fails.
    }
  }
  try {
    const response = await fetch(`${ADMIN_BASE_URL}/revoke`, {
      method: "POST",
      body: new URLSearchParams({ client_id: auth.clientId, token }),
      redirect: "error",
      keepalive: true,
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function requestToken(
  auth: StoredAuth,
  params: Record<string, string>,
  pending?: PendingAuth,
) {
  const response = await fetch(`${ADMIN_BASE_URL}/token`, {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: auth.clientId, resource: RESOURCE, ...params }),
    redirect: "error",
  });
  if (!response.ok) {
    const revoked = isRejectedTitlecatGrant(
      response.status,
      await response.json().catch(() => null),
    );
    // Intermediaries can send a plain 401 during an outage. Only an OAuth rejection ends the session.
    const status = response.status === 401 && !revoked ? 503 : response.status;
    throw new Error(`TitleCat sign-in failed (${response.status}).`, {
      cause: {
        status,
        code: revoked ? "unauthorized" : null,
        provider: null,
      } satisfies RequestFailure,
    });
  }
  const body = (await response.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };
  const rotating = params.grant_type === "refresh_token";
  const current = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  if (
    typeof body.access_token !== "string" ||
    !body.access_token ||
    (pending
      ? !isLatestAttempt(pending) ||
        readJson<PendingAuth>(sessionStorage, PENDING_KEY)?.state !== pending.state
      : !current ||
        current.clientId !== auth.clientId ||
        current.sessionId !== auth.sessionId ||
        current.accessToken !== auth.accessToken ||
        current.refreshToken !== auth.refreshToken)
  ) {
    // Sign-out can race a refresh. Its previous refresh token may already be consumed.
    if (
      typeof body.access_token === "string" &&
      body.access_token &&
      (pending || titlecatSessionId() !== (auth.sessionId ?? auth.clientId))
    ) {
      void revokeLogin({
        clientId: auth.clientId,
        redirectUri: auth.redirectUri,
        accessToken: body.access_token,
        ...(body.refresh_token && { refreshToken: body.refresh_token }),
      });
    }
    throw signInRequired();
  }
  const refreshToken = body.refresh_token ?? (rotating ? auth.refreshToken : undefined);
  const next: StoredAuth = {
    clientId: auth.clientId,
    redirectUri: auth.redirectUri,
    ...(auth.scope === undefined ? {} : { scope: auth.scope }),
    sessionId: rotating ? (auth.sessionId ?? auth.clientId) : randomToken(),
    accessToken: body.access_token,
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(body.expires_in ? { expiresAt: Date.now() + body.expires_in * 1000 } : {}),
  };
  writeAuth(next);
  if (!rotating && current?.accessToken) void revokeLogin(current);
  return body.access_token;
}

let completing: { readonly search: string; readonly result: Promise<string> } | null = null;

/**
 * Exchanges the callback's code for tokens and returns the in-app path sign-in started from.
 * Repeat calls for the same callback share one exchange; the code and verifier are single-use.
 */
export function completeTitlecatSignIn(search: URLSearchParams) {
  const key = search.toString();
  if (completing?.search !== key) completing = { search: key, result: exchangeCode(search) };
  return completing.result;
}

async function exchangeCode(search: URLSearchParams) {
  const pending = readJson<PendingAuth>(sessionStorage, PENDING_KEY);
  // Any page can open the desktop deep link, so its error text shows only for our own request.
  if (pending === null || search.get("state") !== pending.state || !isLatestAttempt(pending)) {
    throw new Error("TitleCat sign-in did not complete. Start again from Panther.");
  }
  const code = search.get("code");
  if (code === null) {
    retireAttempt(pending.state);
    throw new Error(search.get("error_description") ?? "TitleCat sign-in did not complete.");
  }
  await requestToken(
    { clientId: pending.clientId, redirectUri: pending.redirectUri, scope: SCOPE },
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
    },
    pending,
  );
  // An employee can withdraw tool access even while the exchange is in flight.
  notifyAuthChanged(retireAttempt(pending.state));
  return titlecatReturnPath(pending.returnTo);
}

export function signOutOfTitlecat(onLinked?: () => void) {
  completing = null;
  withdrawPendingAgentConsent();
  localStorage.removeItem(PENDING_KEY);
  sessionStorage.removeItem(PENDING_KEY);
  const auth = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  clearTokens();
  return revokeLogin(auth, onLinked);
}

let refreshing: { readonly token: string; readonly result: Promise<string> } | null = null;

export async function accessToken(rejectedAccessToken?: string): Promise<string> {
  if (chromePanel) throw signInRequired();
  const auth = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  if (auth?.accessToken === undefined) throw signInRequired();
  if (
    auth.accessToken !== rejectedAccessToken &&
    (auth.expiresAt === undefined || auth.expiresAt - 60_000 > Date.now())
  ) {
    return auth.accessToken;
  }
  const refreshToken = auth.refreshToken;
  if (refreshToken === undefined) {
    clearTokens();
    throw signInRequired();
  }
  // The server rotates refresh tokens and rejects a reused one, so parallel requests share one refresh.
  if (refreshing?.token === refreshToken) return refreshing.result;
  const refresh = async () => {
    checkSession(auth.sessionId ?? auth.clientId);
    const latest = readJson<StoredAuth>(localStorage, STORAGE_KEY);
    if (
      latest?.accessToken &&
      (latest.accessToken !== auth.accessToken || latest.refreshToken !== refreshToken)
    ) {
      return latest.accessToken;
    }
    return requestToken(auth, { grant_type: "refresh_token", refresh_token: refreshToken });
  };
  // Rotation invalidates the previous grant, including for all other open Panther windows.
  const result = (
    typeof navigator !== "undefined" && navigator.locks
      ? navigator.locks.request("panther:titlecat-refresh", refresh)
      : refresh()
  )
    .catch((error: unknown) => {
      const latest = readJson<StoredAuth>(localStorage, STORAGE_KEY);
      if (titlecatSessionId() !== (auth.sessionId ?? auth.clientId)) throw signInRequired();
      // Another tab or window refreshed first with the same token.
      if (
        latest?.accessToken !== undefined &&
        (latest.accessToken !== auth.accessToken || latest.refreshToken !== refreshToken)
      ) {
        return latest.accessToken;
      }
      // A transient outage or rate limit does not invalidate a refresh grant.
      if (titlecatErrorCode(error) !== "unauthorized") throw error;
      clearTokens(auth.accessToken);
      throw signInRequired();
    })
    .finally(() => {
      if (refreshing?.token === refreshToken) refreshing = null;
    });
  refreshing = { token: refreshToken, result };
  return result;
}

const TitlecatErrorCode = Schema.Literals([
  "rate_limited",
  "not_connected",
  "missing_scope",
  "reconnect_required",
  "provider_error",
  "unsupported_method",
  "conflict",
  "index_mismatch",
  "draft_changed",
  "send_not_started",
  "too_large",
  "invalid_request",
  "unauthorized",
  "sensitive_text",
  "private_session",
  "unavailable",
]);
export type TitlecatErrorCode = typeof TitlecatErrorCode.Type;
const isTitlecatErrorCode = Schema.is(TitlecatErrorCode);

interface RequestFailure {
  readonly status: number;
  readonly code: TitlecatErrorCode | null;
  readonly provider: string | null;
  /** The scope to grant, with `missing_scope`. */
  readonly scope?: string;
  /** Google's or Slack's own HTTP status, with `provider_error`. */
  readonly providerStatus?: number;
  readonly providerReason?: string;
  readonly retryAfterSeconds?: number;
}

const ErrorPayload = Schema.Struct({
  error: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
  provider: Schema.optionalKey(Schema.NullOr(Schema.String)),
  scope: Schema.optionalKey(Schema.String),
  providerStatus: Schema.optionalKey(Schema.Number),
  providerReason: Schema.optionalKey(Schema.String),
  retryAfterSeconds: Schema.optionalKey(Schema.Number),
});
const decodeErrorPayload = Schema.decodeUnknownOption(ErrorPayload);

function requestFailureMessage(status: number) {
  switch (status) {
    case 403:
      return "Your TitleCat account doesn’t have access.";
    case 404:
      return "TitleCat couldn’t find what you requested.";
    case 429:
      return "TitleCat has received too many requests. Wait a moment.";
    default:
      return "TitleCat couldn’t complete the request.";
  }
}

/** Keeps the admin server's stable `code` on the thrown error; views branch on it, not on text. */
function titlecatRequestError(status: number, body: unknown) {
  const payload = Option.getOrNull(decodeErrorPayload(body));
  const message = payload?.error?.trim() || requestFailureMessage(status);
  const code = isTitlecatErrorCode(payload?.code)
    ? payload.code
    : status === 409
      ? "conflict"
      : null;
  const failure: RequestFailure = {
    status,
    code,
    provider: payload?.provider ?? null,
    ...(payload?.scope === undefined ? {} : { scope: payload.scope }),
    ...(payload?.providerStatus === undefined ? {} : { providerStatus: payload.providerStatus }),
    ...(payload?.providerReason === undefined ? {} : { providerReason: payload.providerReason }),
    ...(payload?.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: payload.retryAfterSeconds }),
  };
  return new Error(message, { cause: failure });
}

function requestFailure(error: unknown): RequestFailure | null {
  const cause = error instanceof Error ? error.cause : null;
  return typeof cause === "object" &&
    cause !== null &&
    "status" in cause &&
    typeof cause.status === "number" &&
    "code" in cause
    ? (cause as RequestFailure)
    : null;
}

/** HTTP status of a failed admin server request, or null when it never got a response. */
export function titlecatErrorStatus(error: unknown): number | null {
  return requestFailure(error)?.status ?? null;
}

export function titlecatProviderStatus(error: unknown): number | null {
  return requestFailure(error)?.providerStatus ?? null;
}

export function titlecatRateLimited(error: unknown) {
  const failure = requestFailure(error);
  if (!failure) return false;
  const status = failure.providerStatus ?? failure.status;
  return (
    failure.status === 429 ||
    status === 429 ||
    (status === 403 &&
      (failure.providerReason === "userRateLimitExceeded" ||
        failure.providerReason === "rateLimitExceeded"))
  );
}

export function titlecatErrorCode(error: unknown): TitlecatErrorCode | null {
  return requestFailure(error)?.code ?? null;
}

/** The employee hasn't connected that Google or Slack account. */
export function isTitlecatNotConnected(error: unknown) {
  return titlecatErrorCode(error) === "not_connected";
}

// Parser diagnostics can include the entire document. Keep only the source for debugging.
export function unreadableTitlecatResponse(source: string) {
  return new Error("Panther couldn’t read the response from TitleCat.", { cause: { source } });
}

const decoders = new WeakMap<Schema.Top, (value: unknown) => unknown>();

/**
 * Checks a response against `schema` and returns it unchanged, so fields Panther doesn't model
 * survive. Schemas here never transform, so a value that decodes is already an `A`.
 */
export function decodeTitlecatResponse<A>(schema: Schema.Codec<A>, value: unknown, source: string) {
  let decode = decoders.get(schema);
  if (decode === undefined) {
    decode = Schema.decodeUnknownSync(schema);
    decoders.set(schema, decode);
  }
  try {
    decode(value);
  } catch {
    throw unreadableTitlecatResponse(source);
  }
  return value as A;
}

export interface TitlecatRequestOptions {
  readonly method?: "GET" | "POST" | "PUT" | "DELETE";
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  /**
   * Whether repeating the request is harmless, so a network failure may retry it. Defaults to
   * GET; proxy calls set it from the provider method they forward.
   */
  readonly read?: boolean;
  /** A rejected label edit may retry on a definite rate limit, never on a lost response. */
  readonly retryRateLimit?: boolean;
  readonly priority?: "background" | "interactive";
  /** A local timing hook per attempt, with queue wait and backoff duration only on a definite throttle. */
  readonly measure?: (queueWaitMs: number) => (retryMs?: number) => void;
}

// The admin server rate-limits each employee, so Panther pages share a small in-flight budget
// and back off on 429 instead of bursting dozens of provider calls at once.
const MAX_IN_FLIGHT = 6;
const MAX_ATTEMPTS = 3;
let inFlight = 0;
interface QueuedRequest {
  priority: number;
  readonly signal: AbortSignal | undefined;
  readonly start: () => void;
}
const waiting: QueuedRequest[] = [];
const interactiveSignals = new WeakSet<AbortSignal>();

function scheduleRequests() {
  while (waiting.length && inFlight < MAX_IN_FLIGHT) {
    // Background prefetch leaves two slots available for a click or write.
    if (waiting[0]!.priority === 2 && inFlight >= MAX_IN_FLIGHT - 2) return;
    inFlight++;
    waiting.shift()!.start();
  }
}

/** A visible reader gets interactive priority for the rest of a shared read. */
export function promoteTitlecatRequests(signal: AbortSignal) {
  interactiveSignals.add(signal);
  let promoted = false;
  for (const waiter of waiting) {
    if (waiter.signal === signal && waiter.priority > 0) {
      waiter.priority = 0;
      promoted = true;
    }
  }
  if (!promoted) return;
  waiting.sort((a, b) => a.priority - b.priority);
  scheduleRequests();
}

function requestPriority(
  priority: TitlecatRequestOptions["priority"],
  signal: AbortSignal | undefined,
) {
  return signal && interactiveSignals.has(signal) ? "interactive" : priority;
}

async function withSlot<A>(
  run: (queueWaitMs: number) => Promise<A>,
  priority: TitlecatRequestOptions["priority"],
  signal: AbortSignal | undefined,
): Promise<A> {
  signal?.throwIfAborted();
  const resolved = requestPriority(priority, signal);
  const rank = resolved === "interactive" ? 0 : resolved === "background" ? 2 : 1;
  const queuedAt = performance.now();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const index = waiting.indexOf(entry);
      if (index !== -1) waiting.splice(index, 1);
      reject(signal?.reason);
    };
    const entry: QueuedRequest = {
      priority: rank,
      signal,
      start: () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      },
    };
    waiting.push(entry);
    waiting.sort((a, b) => a.priority - b.priority);
    signal?.addEventListener("abort", onAbort, { once: true });
    scheduleRequests();
  });
  const queueWaitMs = Math.max(0, performance.now() - queuedAt);
  try {
    return await run(queueWaitMs);
  } finally {
    inFlight--;
    scheduleRequests();
  }
}

function delay(ms: number, signal: AbortSignal | undefined) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}

function retryDelayMs(response: Response | null, attempt: number, error?: unknown) {
  const value = response?.headers.get("Retry-After");
  const seconds = Number(value);
  const header =
    value && !Number.isFinite(seconds) ? (Date.parse(value) - Date.now()) / 1000 : seconds;
  const retryAfter = Math.max(
    Number.isFinite(header) ? header : 0,
    requestFailure(error)?.retryAfterSeconds ?? 0,
  );
  return (retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt) + Math.random() * 500;
}

/** Calls a Panther endpoint (`/api/...` on the admin server) as the signed-in employee. */
export async function requestTitlecat<A>(
  path: string,
  options: TitlecatRequestOptions = {},
): Promise<A> {
  const sessionId = titlecatSessionId();
  const response = await titlecatResponse(path, options, sessionId);
  const data: unknown = await response.json().catch((error: unknown) => {
    checkSession(sessionId);
    if (error instanceof SyntaxError) throw unreadableTitlecatResponse(path);
    throw error;
  });
  if (chromePanel) await checkChromeResponseSession(sessionId);
  else checkSession(sessionId);
  return data as A;
}

/** Bytes from a Panther endpoint, such as a Slack file the admin server proxies. */
export async function requestTitlecatBlob(
  path: string,
  options: TitlecatRequestOptions = {},
): Promise<Blob> {
  const sessionId = titlecatSessionId();
  const data = await (await titlecatResponse(path, options, sessionId)).blob();
  if (chromePanel) await checkChromeResponseSession(sessionId);
  else checkSession(sessionId);
  return data;
}

async function checkChromeResponseSession(sessionId: string | null) {
  checkSession(sessionId);
  const session = await getChromeTitlecatSession();
  if (session?.id !== sessionId || !session.records) throw signInRequired();
  checkSession(sessionId);
}

function isChromeRecordRequest(method: string, path: string) {
  if (method === "PUT")
    return path === "/api/panther-records/links" || path === chromeItemLinksPath;
  if (method !== "GET") return false;
  const match = /^\/api\/panther-records\/([a-z-]+)\/([a-f0-9-]+)$/i.exec(path);
  return match !== null && recordLocator(match[1] ?? null, match[2] ?? null) !== null;
}

async function requestAccessToken(sessionId: string | null, rejected?: string) {
  checkSession(sessionId);
  const token = chromePanel
    ? await getChromeTitlecatAccessToken(sessionId, rejected)
    : await accessToken(rejected);
  checkSession(sessionId);
  if (!token) throw signInRequired();
  return token;
}

async function titlecatResponse(
  path: string,
  {
    method = "GET",
    query = {},
    body,
    signal,
    read = method === "GET",
    retryRateLimit = false,
    priority,
    measure,
  }: TitlecatRequestOptions,
  sessionId: string | null,
): Promise<Response> {
  if (chromePanel && !isTitlecatSignedIn() && !isChromeRecordRequest(method, path))
    throw signInRequired();
  const url = new URL(`${requestBaseUrl}${path}`);
  url.search = new URLSearchParams(query).toString();
  let rejectedAccessToken: string | undefined;
  for (let attempt = 1; ; attempt += 1) {
    let response: Response;
    let token: string | undefined;
    let finish: ReturnType<NonNullable<TitlecatRequestOptions["measure"]>> | undefined;
    try {
      response = await withSlot(
        async (queueWaitMs) => {
          signal?.throwIfAborted();
          checkSession(sessionId);
          token = await requestAccessToken(sessionId, rejectedAccessToken);
          signal?.throwIfAborted();
          finish = measure?.(queueWaitMs);
          return fetch(url, {
            method,
            headers: {
              Authorization: `Bearer ${token}`,
              ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            ...(signal === undefined ? {} : { signal }),
            redirect: "error",
            cache: "no-store",
            ...(chromePanel ? { credentials: "omit", referrerPolicy: "no-referrer" } : {}),
          });
        },
        priority,
        signal,
      );
      checkSession(sessionId);
    } catch (error) {
      finish?.();
      // A write may have reached Slack or Google before the connection dropped; never resend it.
      if (signal?.aborted || !read || !(error instanceof TypeError) || attempt >= MAX_ATTEMPTS) {
        throw error;
      }
      await delay(retryDelayMs(null, attempt), signal);
      continue;
    }
    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      if (chromePanel) await checkChromeResponseSession(sessionId);
      else checkSession(sessionId);
      const error = titlecatRequestError(response.status, payload);
      if (response.status === 401 && rejectedAccessToken === undefined && token) {
        finish?.();
        if (read) {
          rejectedAccessToken = token;
          continue;
        }
        signal?.throwIfAborted();
        await requestAccessToken(sessionId, token);
        throw error;
      }
      const retryMs = titlecatRateLimited(error)
        ? retryDelayMs(response, attempt, error)
        : undefined;
      finish?.(retryMs);
      // A longer Retry-After is a stop signal, never truncate it and retry early.
      if (
        (read || retryRateLimit) &&
        attempt < MAX_ATTEMPTS &&
        requestPriority(priority, signal) !== "background" &&
        retryMs !== undefined &&
        retryMs < 61_000
      ) {
        await delay(retryMs, signal);
        continue;
      }
      throw error;
    }
    finish?.();
    return response;
  }
}

/**
 * Opens a long-lived response such as an event stream. It skips the shared request budget, which
 * an open stream would hold forever, and leaves every status but 401 to the caller.
 */
export async function openTitlecatStream(
  path: string,
  signal: AbortSignal,
  body?: Readonly<Record<string, string | number | readonly string[]>> | Blob,
): Promise<Response> {
  const sessionId = titlecatSessionId();
  if (chromePanel && !isTitlecatSignedIn()) throw signInRequired();
  checkSession(sessionId);
  const token = await requestAccessToken(sessionId);
  const response = await fetch(`${requestBaseUrl}${path}`, {
    ...(body && { method: "POST", body: body instanceof Blob ? body : JSON.stringify(body) }),
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body
        ? {
            Accept: "application/octet-stream",
            "Content-Type": body instanceof Blob ? "application/octet-stream" : "application/json",
          }
        : { Accept: "text/event-stream" }),
    },
    redirect: "error",
    cache: "no-store",
    ...(chromePanel ? { credentials: "omit" as const } : {}),
    signal,
  });
  if (chromePanel) await checkChromeResponseSession(sessionId);
  else checkSession(sessionId);
  if (response.status === 401) {
    const error = titlecatRequestError(response.status, await response.json().catch(() => null));
    checkSession(sessionId);
    signal.throwIfAborted();
    await requestAccessToken(sessionId, token);
    throw error;
  }
  return response;
}

/**
 * Sends a file's bytes to a Panther endpoint, reporting upload progress (0–1). Uses XHR because
 * fetch can't report upload progress.
 */
export async function uploadToTitlecat(
  path: string,
  {
    query = {},
    body,
    onProgress,
    signal,
  }: {
    readonly query?: Readonly<Record<string, string>>;
    readonly body: Blob;
    readonly onProgress?: (fraction: number) => void;
    readonly signal?: AbortSignal;
  },
): Promise<void> {
  if (chromePanel && !isTitlecatSignedIn()) throw signInRequired();
  const url = new URL(`${requestBaseUrl}${path}`);
  url.search = new URLSearchParams(query).toString();
  const sessionId = titlecatSessionId();
  checkSession(sessionId);
  const token = await requestAccessToken(sessionId);
  signal?.throwIfAborted();
  const request = new XMLHttpRequest();
  const settled = new Promise<void>((resolve, reject) => {
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) onProgress?.(event.loaded / event.total);
    });
    request.addEventListener("load", () => void finish().catch(reject));
    async function finish() {
      if (chromePanel) await checkChromeResponseSession(sessionId);
      else checkSession(sessionId);
      if (request.status >= 200 && request.status < 300) {
        resolve();
        return;
      }
      let payload: unknown = null;
      try {
        payload = JSON.parse(request.responseText);
      } catch {
        // A proxy error page isn't JSON; keep the status message.
      }
      reject(titlecatRequestError(request.status, payload));
    }
    request.addEventListener("error", () =>
      reject(new TypeError("The upload didn't reach TitleCat.")),
    );
    request.addEventListener("abort", () =>
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError")),
    );
  });
  signal?.addEventListener("abort", () => request.abort(), { once: true });
  request.open("POST", url);
  request.setRequestHeader("Authorization", `Bearer ${token}`);
  request.setRequestHeader("Content-Type", "application/octet-stream");
  request.send(body);
  return settled.catch(async (error: unknown) => {
    if (titlecatErrorStatus(error) === 401) {
      checkSession(sessionId);
      signal?.throwIfAborted();
      await requestAccessToken(sessionId, token);
    }
    throw error;
  });
}
