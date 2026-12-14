import type { WorkBrowserState } from "@t3tools/contracts";
import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";
import * as Electron from "electron";
import { extensionOrigin, packages } from "./packages.ts";
import { webAddress } from "./policy.ts";
import { WORK_EXTENSION_EVENT } from "./protocol.ts";

const record = (value: unknown) =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

export function webshareEndpoint(details: unknown) {
  const { scope, value } = record(details);
  const { mode, rules } = record(value);
  const { scheme, host, port } = record(record(rules).singleProxy);
  if (
    scope !== "regular" ||
    mode !== "fixed_servers" ||
    scheme !== "http" ||
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    typeof host !== "string" ||
    !(
      host === "p.webshare.io" ||
      (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) &&
        URL.parse("http://" + host)?.hostname === host &&
        !isPrivateNetworkHost(host))
    )
  )
    throw new Error("Unsupported Webshare proxy");
  return { host, port };
}

// Give only the pinned Webshare extension its own dashboard SSO, never the
// desktop's cookies, the user's Chrome profile or an arbitrary cookie API.
export async function webshareCookie(session: Electron.Session, method: string, input: unknown) {
  const { url, name, value, expirationDate } = record(input);
  if (
    (url !== "https://dashboard.webshare.io" && url !== "https://proxy2.webshare.io") ||
    (name !== "webshare_extension_version" && name !== "ssotoken" && name !== "_federationToken")
  )
    throw new Error("Unsupported Webshare cookie");
  if (method === "cookies.get") {
    const [cookie] = await session.cookies.get({ url, name });
    return cookie ?? null;
  }
  if (method === "cookies.remove" && name === "ssotoken") {
    await session.cookies.remove(url, name);
    return { url, name };
  }
  if (
    method !== "cookies.set" ||
    name === "_federationToken" ||
    typeof value !== "string" ||
    value.length > 4096
  )
    throw new Error("Unsupported Webshare cookie operation");
  await session.cookies.set({
    url,
    name,
    value,
    domain: ".webshare.io",
    path: "/",
    secure: true,
    sameSite: "strict",
    ...(typeof expirationDate === "number" ? { expirationDate } : {}),
  });
  return { url, name };
}

type Endpoint = ReturnType<typeof webshareEndpoint>;
type Answer = (user?: string, password?: string) => void;

// The extension's email sign-in waits for postMessage from this exact popup.
// Converting window.open to a tab destroys the opener and loses the reply.
export function webshareChallenge(host: Electron.BrowserWindow, opener: Electron.WebContents) {
  const allowed = (raw: string) => {
    const url = webAddress(raw);
    return (
      url?.origin === "https://dashboard.webshare.io" ||
      url?.origin === "https://proxy2.webshare.io"
    );
  };
  opener.once("did-create-window", (child) => {
    const close = () => {
      if (!child.isDestroyed()) child.destroy();
    };
    const page = child.webContents;
    page.setWindowOpenHandler(() => ({ action: "deny" }));
    page.on("will-navigate", (event) => {
      if (!allowed(event.url)) event.preventDefault();
    });
    page.on("will-redirect", (event) => {
      if (event.isMainFrame && !allowed(event.url)) event.preventDefault();
    });
    opener.once("destroyed", close);
    child.once("closed", () => {
      opener.off("destroyed", close);
      if (!opener.isDestroyed()) opener.focus();
    });
  });
  return {
    action: "allow",
    overrideBrowserWindowOptions: {
      parent: host,
      modal: true,
      width: 430,
      height: 550,
      title: "Verify your Webshare sign-in",
      webPreferences: {
        session: opener.session,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        webviewTag: false,
      },
    },
  } as const;
}

const callbackUrl = "https://" + packages.Webshare.id + ".chromiumapp.org/auth/google";
export function webshareGoogleLogin(input: unknown) {
  const { url, interactive } = record(input);
  const target = webAddress(url);
  if (
    !target ||
    interactive !== true ||
    target.origin + target.pathname !== "https://accounts.google.com/o/oauth2/v2/auth"
  )
    return null;
  const expected = {
    client_id: "186704426882-l16ev1p3h8eai6btjq3b929csie3kgm5.apps.googleusercontent.com",
    redirect_uri: callbackUrl,
    scope: "openid profile email",
    response_type: "code",
  };
  for (const [key, value] of Object.entries(expected)) {
    const values = target.searchParams.getAll(key);
    if (values.length !== 1 || values[0] !== value) return null;
  }
  return target.href;
}

export function openWebshareLogin(
  host: Electron.BrowserWindow,
  session: Electron.Session,
  url: string,
) {
  const login = new Electron.BrowserWindow({
    parent: host,
    modal: true,
    width: 520,
    height: 680,
    title: "Sign in to Webshare",
    webPreferences: {
      session,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false,
      webviewTag: false,
    },
  });
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const close = () => {
    if (!login.isDestroyed()) login.destroy();
  };
  login.once("closed", () => resolve(null));
  const contents = login.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  const navigate = (event: Electron.Event & { url: string; isMainFrame: boolean }) => {
    if (!event.isMainFrame) return;
    const to = webAddress(event.url);
    if (to?.origin === "https://accounts.google.com") return;
    event.preventDefault();
    if (to && to.origin + to.pathname === callbackUrl) resolve(to.href);
    close();
  };
  contents.on("will-redirect", navigate);
  contents.on("will-navigate", navigate);
  void login.loadURL(url).catch(close);
  return { close, promise };
}

export class WebshareProxy {
  private endpoint: Endpoint | null = null;
  private queue = Promise.resolve();
  private counter = 0;
  private initial: PromiseWithResolvers<void> | null = null;
  private readonly pending = new Map<number, Answer>();
  private readonly pages = new Set<Electron.WebContents>();
  private readonly session: Electron.Session;
  private readonly changed: () => void;
  status: WorkBrowserState["proxy"] = "off";

  constructor(session: Electron.Session, changed: () => void) {
    this.session = session;
    this.changed = changed;
  }

  // Webshare restores its selection from extension storage after loadExtension
  // resolves. Wait for the worker's first set/clear before opening a website.
  beginRestore() {
    this.initial = Promise.withResolvers<void>();
  }

  finishRestore() {
    this.initial?.resolve();
    this.initial = null;
  }

  restoreFailed() {
    if (!this.initial) return;
    this.status = "blocked";
    this.finishRestore();
    this.changed();
  }

  async restored() {
    const initial = this.initial;
    if (!initial) return;
    const deadline = AbortSignal.timeout(5000);
    const expired = () => {
      if (this.initial !== initial) return;
      this.restoreFailed();
    };
    deadline.addEventListener("abort", expired, { once: true });
    await initial.promise;
    deadline.removeEventListener("abort", expired);
  }

  get restoring() {
    return this.initial !== null;
  }

  get waitingForSettings() {
    return this.restoring || this.status === "blocked" || this.status === "connecting";
  }

  bind(page: Electron.WebContents) {
    this.pages.add(page);
    page.once("destroyed", () => this.pages.delete(page));
    if (this.status !== "off") page.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    page.on("login", (event, details, auth, reply) => {
      const current = this.endpoint;
      if (
        !current ||
        !auth.isProxy ||
        page.session !== this.session ||
        auth.host !== current.host ||
        auth.port !== current.port
      )
        return;
      event.preventDefault();
      if (!details.firstAuthAttempt || this.pending.size >= 32) {
        reply();
        this.status = "error";
        this.changed();
        return;
      }
      const id = ++this.counter;
      // oxlint-disable-next-line effecttsgo/global-timers -- Electron holds a proxy challenge open until the native login callback is answered.
      const timer = setTimeout(() => finish(), 8000);
      const finish: Answer = (user, password) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        if (!page.isDestroyed() && current === this.endpoint && user && password)
          reply(user, password);
        else reply();
      };
      this.pending.set(id, finish);
      const scope = extensionOrigin("Webshare");
      void this.session.serviceWorkers
        .startWorkerForScope(scope)
        .then((worker) => {
          if (
            worker.scope !== scope ||
            worker.isDestroyed() ||
            current !== this.endpoint ||
            !this.pending.has(id)
          )
            return finish();
          worker.send(WORK_EXTENSION_EVENT, "proxy.challenge", [id, current]);
        })
        .catch(() => finish());
    });
  }

  answer(id: unknown, result: unknown) {
    if (typeof id !== "number") return;
    const { username, password } = record(record(result).authCredentials);
    const finish = this.pending.get(id);
    if (
      typeof username === "string" &&
      username.length <= 2048 &&
      typeof password === "string" &&
      password.length <= 2048
    )
      finish?.(username, password);
    else finish?.();
  }

  configure(next: Endpoint | null) {
    this.queue = this.queue
      .catch(() => {})
      .then(async () => {
        if (
          (this.status === "on" || this.status === "off") &&
          this.endpoint?.host === next?.host &&
          this.endpoint?.port === next?.port
        )
          return;
        this.endpoint = null;
        for (const finish of this.pending.values()) finish();
        this.status = "connecting";
        this.changed();
        try {
          if (next) {
            for (const page of this.pages)
              page.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
          }
          await this.session.setProxy(
            next
              ? {
                  mode: "fixed_servers",
                  proxyRules: "http://" + next.host + ":" + next.port,
                  proxyBypassRules: "webshare.io,*.webshare.io,*.posthog.com",
                }
              : { mode: "system" },
          );
          await this.session.clearAuthCache();
          await this.session.closeAllConnections();
          if (!next) {
            for (const page of this.pages) page.setWebRTCIPHandlingPolicy("default");
          }
          this.endpoint = next;
          this.status = next ? "on" : "off";
        } catch {
          this.status = "blocked";
          this.finishRestore();
          throw new Error("Could not change the browser proxy");
        } finally {
          this.changed();
        }
      });
    return this.queue.then(() => this.finishRestore());
  }
}
