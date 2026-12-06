// TitleCat Admin client: OAuth (PKCE + dynamic registration) and JSON endpoints on the
// TitleCat Admin server, which also proxies each employee's own Gmail, Calendar and Slack.

const ADMIN_BASE_URL =
  import.meta.env.VITE_TITLECAT_ADMIN_URL?.replace(/\/$/, "") ??
  "https://app.titlecat.com/titlecat-admin";
const RESOURCE = "https://app.titlecat.com/titlecat-admin/mcp";
const SCOPE = "sessions:read offline_access";
const STORAGE_KEY = "panther:titlecat-auth";
const PENDING_KEY = "panther:titlecat-auth-pending";
const TITLECAT_CALLBACK_PATH = "/titlecat-callback";

interface StoredAuth {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly accessToken?: string;
  readonly refreshToken?: string;
  readonly expiresAt?: number;
}

interface PendingAuth {
  readonly state: string;
  readonly verifier: string;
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
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "TitleCat Workspace",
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
  return { clientId: body.client_id, redirectUri };
}

/** Sends the browser to TitleCat's sign-in page; returns to TITLECAT_CALLBACK_PATH. */
export async function startTitlecatSignIn() {
  const redirectUri = `${window.location.origin}${TITLECAT_CALLBACK_PATH}`;
  const existing = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  const auth = existing?.redirectUri === redirectUri ? existing : await registerClient(redirectUri);
  writeAuth(auth);

  const verifier = randomToken();
  const challenge = base64Url(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  );
  const pending: PendingAuth = { state: randomToken(), verifier };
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
  window.location.assign(url.toString());
}

async function requestToken(auth: StoredAuth, params: Record<string, string>) {
  const response = await fetch(`${ADMIN_BASE_URL}/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: auth.clientId, resource: RESOURCE, ...params }),
  });
  if (!response.ok) {
    throw new Error(`TitleCat sign-in failed (${response.status}).`);
  }
  const body = (await response.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };
  const refreshToken = body.refresh_token ?? auth.refreshToken;
  const next: StoredAuth = {
    clientId: auth.clientId,
    redirectUri: auth.redirectUri,
    accessToken: body.access_token,
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(body.expires_in ? { expiresAt: Date.now() + body.expires_in * 1000 } : {}),
  };
  writeAuth(next);
  return body.access_token;
}

/** Exchanges the callback's code for tokens. */
export async function completeTitlecatSignIn(search: URLSearchParams) {
  const pending = readJson<PendingAuth>(sessionStorage, PENDING_KEY);
  const auth = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  sessionStorage.removeItem(PENDING_KEY);
  const code = search.get("code");
  if (pending === null || auth === null || code === null || search.get("state") !== pending.state) {
    throw new Error(search.get("error_description") ?? "TitleCat sign-in did not complete.");
  }
  await requestToken(auth, {
    grant_type: "authorization_code",
    code,
    redirect_uri: auth.redirectUri,
    code_verifier: pending.verifier,
  });
}

export function signOutOfTitlecat() {
  localStorage.removeItem(STORAGE_KEY);
}

async function accessToken(): Promise<string> {
  const auth = readJson<StoredAuth>(localStorage, STORAGE_KEY);
  if (auth?.accessToken === undefined) throw signInRequired();
  if (auth.expiresAt === undefined || auth.expiresAt - 60_000 > Date.now()) {
    return auth.accessToken;
  }
  if (auth.refreshToken === undefined) throw signInRequired();
  return requestToken(auth, {
    grant_type: "refresh_token",
    refresh_token: auth.refreshToken,
  }).catch(() => {
    throw signInRequired();
  });
}

interface RequestFailure {
  readonly status: number;
  readonly provider: string | null;
}

/** HTTP status of a failed admin server request; 409 means the Google or Slack account is not connected. */
function titlecatErrorStatus(error: unknown): number | null {
  const cause = error instanceof Error ? error.cause : null;
  return typeof cause === "object" &&
    cause !== null &&
    "status" in cause &&
    typeof cause.status === "number"
    ? cause.status
    : null;
}

/** The admin server answers 409 when the employee hasn't connected that Google or Slack account. */
export function isTitlecatNotConnected(error: unknown) {
  return titlecatErrorStatus(error) === 409;
}

export interface TitlecatRequestOptions {
  readonly method?: "GET" | "POST";
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}

/** Calls a Panther endpoint (`/api/...` on the admin server) as the signed-in employee. */
// The admin server rate-limits each employee, so Panther pages share a small in-flight budget
// and back off on 429 instead of bursting dozens of provider calls at once.
const MAX_IN_FLIGHT = 6;
const MAX_ATTEMPTS = 3;
let inFlight = 0;
const waiting: Array<() => void> = [];

async function withSlot<A>(run: () => Promise<A>): Promise<A> {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>((resolve) => waiting.push(resolve));
  inFlight += 1;
  try {
    return await run();
  } finally {
    inFlight -= 1;
    waiting.shift()?.();
  }
}

function delay(ms: number, signal: AbortSignal | undefined) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

function retryDelayMs(response: Response | null, attempt: number) {
  const retryAfter = Number(response?.headers.get("Retry-After"));
  const base =
    Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** attempt;
  return Math.min(base, 30_000) + Math.random() * 500;
}

/** Calls a Panther endpoint (`/api/...` on the admin server) as the signed-in employee. */
export async function requestTitlecat<A>(
  path: string,
  { method = "GET", query = {}, body, signal }: TitlecatRequestOptions = {},
): Promise<A> {
  const url = new URL(`${ADMIN_BASE_URL}${path}`);
  url.search = new URLSearchParams(query).toString();
  for (let attempt = 1; ; attempt += 1) {
    let response: Response;
    try {
      response = await withSlot(async () =>
        fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${await accessToken()}`,
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(signal === undefined ? {} : { signal }),
        }),
      );
    } catch (error) {
      // A rate-limited response without CORS headers reaches the page as a network TypeError.
      if (signal?.aborted || !(error instanceof TypeError) || attempt >= MAX_ATTEMPTS) throw error;
      await delay(retryDelayMs(null, attempt), signal);
      continue;
    }
    if (response.status === 429 && attempt < MAX_ATTEMPTS) {
      await delay(retryDelayMs(response, attempt), signal);
      continue;
    }
    if (response.status === 401) throw signInRequired();
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
        provider?: string;
      } | null;
      const failure: RequestFailure = {
        status: response.status,
        provider: payload?.provider ?? null,
      };
      throw new Error(payload?.error ?? `TitleCat request failed (${response.status}).`, {
        cause: failure,
      });
    }
    return (await response.json()) as A;
  }
}
