import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { oauthScopeSetEquals } from "@t3tools/shared/oauthScope";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { titlecatWorkspaceScope } from "../titlecat/workspaceScope";
import { chromeSidePanel, chromeTitlecatOrigin } from "./runtime";

const adminUrl = `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin`;
const resource = `${adminUrl}/mcp`;
const connectScope = "panther:connect offline_access";
const recordScope = "panther:connect panther:records offline_access";
const callbackPath = "titlecat-callback";
const storageName = "panther:chrome-titlecat-account";
const storeName = "account";
const requestTimeoutMs = 15_000;

export const CHROME_TITLECAT_REFRESH_LOCK = `${storageName}:refresh`;
export const CHROME_TITLECAT_SESSION_CHANGED = "panther:titlecat-connect-session-changed";

interface Registration {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly scope?: typeof connectScope | typeof recordScope | typeof titlecatWorkspaceScope;
}

interface AccountTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
}

interface AccountSession extends Registration, AccountTokens {
  readonly id: string;
}

interface AccountState {
  readonly registration?: Registration;
  readonly session?: AccountSession;
  readonly pending?: string;
}

const decodeRegistration = Schema.decodeUnknownOption(
  Schema.Struct({ client_id: Schema.NonEmptyString }),
);
const decodeTokens = Schema.decodeUnknownOption(
  Schema.Struct({
    access_token: Schema.NonEmptyString,
    refresh_token: Schema.NonEmptyString,
    expires_in: Schema.Int,
    token_type: Schema.String,
    scope: Schema.String,
  }),
);

function openAccountDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(storageName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error("Couldn’t open TitleCat account storage."));
  });
}

async function runAccountRequest<A>(
  mode: IDBTransactionMode,
  request: (store: IDBObjectStore) => IDBRequest<A>,
) {
  const database = await openAccountDatabase();
  try {
    return await new Promise<A>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      transaction.onabort = () => reject(new Error("Couldn’t update TitleCat account storage."));
      const result = request(transaction.objectStore(storeName));
      transaction.oncomplete = () => resolve(result.result);
    });
  } finally {
    database.close();
  }
}

async function readAccount() {
  const state = (await runAccountRequest("readonly", (store) => store.get(storeName))) as
    | AccountState
    | undefined;
  return state ?? {};
}

async function writeAccount(state: AccountState) {
  await runAccountRequest("readwrite", (store) => store.put(state, storeName));
}

const events = new EventTarget();
let changeChannel: BroadcastChannel | null = null;
let subscribers = 0;

export function subscribeChromeTitlecatSession(listener: () => void) {
  const changed = () => listener();
  events.addEventListener("change", changed);
  if (!changeChannel) {
    changeChannel = new BroadcastChannel(CHROME_TITLECAT_SESSION_CHANGED);
    changeChannel.onmessage = () => events.dispatchEvent(new Event("change"));
  }
  subscribers += 1;
  return () => {
    events.removeEventListener("change", changed);
    subscribers -= 1;
    if (subscribers === 0) {
      changeChannel?.close();
      changeChannel = null;
    }
  };
}

function publishSessionChanged() {
  events.dispatchEvent(new Event("change"));
  const channel = changeChannel ?? new BroadcastChannel(CHROME_TITLECAT_SESSION_CHANGED);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel only publishes within the extension origin.
  channel.postMessage(null);
  if (!changeChannel) channel.close();
  void chromeSidePanel()
    ?.runtime.sendMessage({ type: CHROME_TITLECAT_SESSION_CHANGED })
    .catch(() => undefined);
}

export async function getChromeTitlecatSession() {
  const { session } = await readAccount();
  if (!session) return null;
  const workspace = session.scope === titlecatWorkspaceScope;
  return { id: session.id, workspace, records: workspace || session.scope === recordScope };
}

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function randomToken() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function postToTitlecat(
  path: string,
  body: URLSearchParams | string,
  options?: { readonly json?: true; readonly keepalive?: true },
) {
  return fetch(`${adminUrl}${path}`, {
    method: "POST",
    body,
    ...(options?.json ? { headers: { "Content-Type": "application/json" } } : {}),
    ...(options?.keepalive ? { keepalive: true } : {}),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(requestTimeoutMs),
  });
}

async function registerClient(redirectUri: string): Promise<Registration> {
  const response = await postToTitlecat(
    "/register",
    JSON.stringify({
      client_name: "Panther for Chrome",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: titlecatWorkspaceScope,
    }),
    { json: true },
  );
  const registration = response.ok
    ? Option.getOrNull(decodeRegistration(await response.json().catch(() => null)))
    : null;
  if (!registration) throw new Error("Couldn’t register Panther with TitleCat.");
  return { clientId: registration.client_id, redirectUri, scope: titlecatWorkspaceScope };
}

class GrantRejected extends Schema.TaggedError<GrantRejected>()("ChromeTitlecatGrantRejected", {
  message: Schema.String,
}) {}

class ChromeTitlecatPermissionDenied extends Schema.TaggedError<ChromeTitlecatPermissionDenied>()(
  "ChromeTitlecatPermissionDenied",
  { message: Schema.String },
) {}

const isGrantRejected = Schema.is(GrantRejected);
export const isChromeTitlecatPermissionDenied = Schema.is(ChromeTitlecatPermissionDenied);

async function requestTokens(registration: Registration, params: Record<string, string>) {
  const response = await postToTitlecat(
    "/token",
    new URLSearchParams({ client_id: registration.clientId, resource, ...params }),
  );
  if (!response.ok) {
    const failure: unknown = await response.json().catch(() => null);
    if (
      response.status === 401 ||
      (response.status === 400 &&
        failure &&
        typeof failure === "object" &&
        "error" in failure &&
        (failure.error === "invalid_grant" || failure.error === "invalid_client"))
    ) {
      throw new GrantRejected({ message: "TitleCat rejected this grant." });
    }
    throw new Error("Couldn’t exchange credentials with TitleCat.");
  }
  const payload = Option.getOrNull(decodeTokens(await response.json().catch(() => null)));
  if (
    !payload ||
    payload.expires_in <= 0 ||
    payload.token_type.toLowerCase() !== "bearer" ||
    !oauthScopeSetEquals(payload.scope, (registration.scope ?? connectScope).split(" "))
  ) {
    throw new Error("TitleCat returned an invalid Panther Connect grant.");
  }
  return {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt: Date.now() + payload.expires_in * 1_000,
  } satisfies AccountTokens;
}

async function revokeSession({ clientId, refreshToken }: AccountSession) {
  return postToTitlecat(
    "/revoke",
    new URLSearchParams({ client_id: clientId, token: refreshToken }),
  )
    .then((response) => response.ok)
    .catch(() => false);
}

function codeFromCallback(callbackUrl: string | undefined, redirectUri: string, state: string) {
  if (!callbackUrl || !URL.canParse(callbackUrl)) return null;
  const expected = new URL(redirectUri);
  const actual = new URL(callbackUrl);
  const callbackState = actual.searchParams.getAll("state");
  const code = actual.searchParams.getAll("code");
  return actual.origin === expected.origin &&
    actual.pathname === expected.pathname &&
    !actual.username &&
    !actual.password &&
    !actual.hash &&
    !actual.searchParams.has("error") &&
    callbackState.length === 1 &&
    callbackState[0] === state &&
    code.length === 1
    ? code[0] || null
    : null;
}

export async function signInToChromeTitlecat() {
  const chrome = chromeSidePanel();
  if (!chrome?.identity) throw new Error("Chrome sign-in is unavailable.");
  if (!(await chrome.permissions.request({ origins: [chromeTitlecatOrigin] }))) {
    throw new ChromeTitlecatPermissionDenied({
      message: "Allow access to TitleCat when Chrome asks, then try again.",
    });
  }

  const identity = chrome.identity;
  const redirectUri = identity.getRedirectURL(callbackPath);
  const state = randomToken();
  const verifier = randomToken();
  const challenge = base64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const existing = await navigator.locks.request(storageName, async () => {
    const account = await readAccount();
    await writeAccount({ ...account, pending: state });
    return account.registration;
  });
  try {
    const registration =
      existing?.redirectUri === redirectUri && existing.scope === titlecatWorkspaceScope
        ? existing
        : await registerClient(redirectUri);
    const ready = await navigator.locks.request(storageName, async () => {
      const account = await readAccount();
      if (account.pending !== state) return false;
      await writeAccount({ ...account, registration });
      return true;
    });
    if (!ready) return;

    const url = new URL(`${adminUrl}/authorize`);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: registration.clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state,
      scope: titlecatWorkspaceScope,
      resource,
    }).toString();
    const callback = await identity.launchWebAuthFlow({ url: url.href, interactive: true });
    const code = codeFromCallback(callback, redirectUri, state);
    if (!code) throw new Error("TitleCat sign-in didn’t complete. Try again.");
    if ((await readAccount()).pending !== state) return;

    const tokens = await requestTokens(registration, {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    });
    const session = { ...registration, ...tokens, id: randomToken() };
    const saved = await navigator.locks
      .request(storageName, async () => {
        const account = await readAccount();
        if (account.pending !== state) return null;
        await writeAccount({ registration, session });
        return { previous: account.session };
      })
      .catch(async (error: unknown) => {
        await revokeSession(session);
        throw error;
      });
    if (!saved) {
      await revokeSession(session);
      return;
    }
    publishSessionChanged();
    if (saved.previous) void revokeSession(saved.previous);
  } finally {
    await navigator.locks.request(storageName, async () => {
      const account = await readAccount();
      if (account.pending === state) {
        const { pending: _pending, ...rest } = account;
        await writeAccount(account.session ? rest : {});
      }
    });
  }
}

export async function signOutOfChromeTitlecat() {
  const session = await navigator.locks.request(storageName, async () => {
    const account = await readAccount();
    await writeAccount(account.registration ? { registration: account.registration } : {});
    return account.session;
  });
  publishSessionChanged();
  return session ? revokeSession(session) : true;
}

export async function getChromeTitlecatAccessToken(
  expectedSessionId: string,
  rejectedAccessToken?: string,
) {
  const usable = ({ expiresAt, accessToken }: AccountSession) =>
    accessToken !== rejectedAccessToken && expiresAt > Date.now() + 60_000;
  const { session } = await readAccount();
  if (session?.id !== expectedSessionId) return null;
  if (usable(session)) return session.accessToken;

  // A refresh token is single-use, but sign-out must still clear local state while one is in flight.
  return navigator.locks.request(CHROME_TITLECAT_REFRESH_LOCK, async () => {
    const { session: current } = await readAccount();
    if (current?.id !== expectedSessionId) return null;
    if (usable(current)) return current.accessToken;
    let next: AccountSession;
    try {
      next = {
        ...current,
        ...(await requestTokens(current, {
          grant_type: "refresh_token",
          refresh_token: current.refreshToken,
          scope: current.scope ?? connectScope,
        })),
      };
    } catch (error) {
      if (!isGrantRejected(error)) throw error;
      const cleared = await navigator.locks.request(storageName, async () => {
        const account = await readAccount();
        if (account.session?.id !== expectedSessionId) return false;
        await writeAccount(account.pending ? { pending: account.pending } : {});
        return true;
      });
      if (cleared) publishSessionChanged();
      return null;
    }
    const saved = await navigator.locks
      .request(storageName, async () => {
        const account = await readAccount();
        if (account.session?.id !== expectedSessionId) return false;
        await writeAccount({ ...account, session: next });
        return true;
      })
      .catch(async (error: unknown) => {
        await revokeSession(next);
        throw error;
      });
    if (!saved) {
      await revokeSession(next);
      return null;
    }
    return next.accessToken;
  });
}
