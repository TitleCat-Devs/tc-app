import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import type { WorkObject } from "../objects/workObject";

export const chromeMicrophoneHtml = "src/panther/chrome-extension/microphone.html";
export const chromeThreadPreviewHtml = "src/panther/chrome-extension/thread-preview.html";

interface ChromeEvent<Listener> {
  addListener(listener: Listener): void;
  removeListener(listener: Listener): void;
}

type SessionChange = Readonly<Record<string, { readonly newValue?: unknown }>>;

interface ChromeExtension {
  readonly runtime: {
    readonly id: string;
    getURL?(path: string): string;
    sendMessage(message: unknown): Promise<unknown>;
  };
  readonly identity?: {
    getRedirectURL(path: string): string;
    launchWebAuthFlow(details: {
      readonly url: string;
      readonly interactive: boolean;
    }): Promise<string | undefined>;
  };
  readonly windows: {
    getCurrent(): Promise<{ readonly id?: number }>;
  };
  readonly tabs?: {
    create(properties: { readonly url: string }): Promise<unknown>;
    getCurrent(): Promise<{ readonly id?: number } | undefined>;
    query(query: {
      readonly active: true;
      readonly windowId: number;
    }): Promise<ReadonlyArray<{ readonly id?: number }>>;
    remove(tabId: number): Promise<void>;
    readonly onActivated: ChromeEvent<
      (info: { readonly tabId: number; readonly windowId: number }) => void
    >;
  };
  readonly storage: {
    readonly local?: {
      get(key: string): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
    readonly session: {
      get(key: string | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      readonly onChanged: ChromeEvent<(changes: SessionChange) => void>;
    };
  };
  readonly permissions: {
    request(permissions: { readonly origins: string[] }): Promise<boolean>;
    contains?(permissions: { readonly origins: string[] }): Promise<boolean>;
    readonly onAdded?: ChromeEvent<() => void>;
    readonly onRemoved?: ChromeEvent<() => void>;
  };
}

export interface ChromeTabThread {
  readonly environmentId: string;
  readonly threadId: string;
  readonly draftId?: string;
}

export function isChromeTabThread(value: unknown): value is ChromeTabThread {
  if (!value || typeof value !== "object") return false;
  const { environmentId, threadId, draftId } = value as Partial<ChromeTabThread>;
  const isId = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 2048;
  return isId(environmentId) && isId(threadId) && (draftId === undefined || isId(draftId));
}

export function chromeTabThreadKey(tabId: number) {
  return `pantherTabThread:${tabId}`;
}

export function chromeSidePanel(): ChromeExtension | null {
  if (typeof window === "undefined" || window.location?.protocol !== "chrome-extension:")
    return null;
  const chrome = (window as Window & { readonly chrome?: ChromeExtension }).chrome;
  return chrome?.runtime?.id === window.location.hostname ? chrome : null;
}

export const chromeTitlecatOrigin = `https://${TITLECAT_ADMIN_HOSTNAME}/*`;

export function chromeConnectionOrigins(relayUrl: string) {
  const relay = normalizeSecureRelayUrl(relayUrl);
  return relay
    ? [chromeTitlecatOrigin, `${relay}/*`, `https://*.${new URL(relay).hostname}/*`]
    : [chromeTitlecatOrigin];
}

export function isChromeSidePanel(url?: URL) {
  const chrome = chromeSidePanel();
  return chrome !== null && (url === undefined || url.origin === window.location.origin);
}

export const CHROME_CAPTURE_OBJECT_KIND = "browser-context";
export const CHROME_DRAFT_CACHE_PREFIX = "draft-item:chrome:";
export const CHROME_RECORD_DRAFT_CACHE_PREFIX = "draft-item:chrome-record:";

export function isChromeProfileCapture(object: WorkObject) {
  return (
    object.kind === CHROME_CAPTURE_OBJECT_KIND ||
    (object.kind === "titlecat-record" && !object.body && !object.fields?.length)
  );
}

export function isChromeWorkspacePath(pathname: string, linkedSession: boolean) {
  if (pathname === "/sessions" && linkedSession) return false;
  return /^\/(?:home|crm|mail|calendar|slack|granola|sessions|records|titlecat|titlecat-callback|browser|setup|welcome|settings\/accounts)(?:\/|$)/.test(
    pathname,
  );
}

export async function requestPantherHostAccess(address: string) {
  const chrome = chromeSidePanel();
  if (!chrome) return;
  const url = new URL(address);
  if (url.username || url.password) throw new Error("Remove credentials from the environment URL.");
  if (!(await chrome.permissions.request({ origins: [`${url.protocol}//${url.hostname}/*`] }))) {
    throw new Error("Allow access to this environment in Chrome to connect.");
  }
}
