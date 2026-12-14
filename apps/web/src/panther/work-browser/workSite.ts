import type { EnvironmentId, WorkBrowserAction } from "@t3tools/contracts";
import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";

import { onTitlecatSessionReset } from "../titlecat/titlecatSession";

// Transfer the site, never a preview grant, customer record path or OAuth callback.
export function workSite(raw: string) {
  const page = URL.parse(raw);
  if (
    !page ||
    page.protocol !== "https:" ||
    page.username ||
    page.password ||
    page.port ||
    isPrivateNetworkHost(page.hostname)
  )
    return null;
  const path = /^\/(login|signin|sign-in)\/?$/.test(page.pathname) ? page.pathname : "/";
  return page.origin + path;
}

type BrowserRequest = Extract<WorkBrowserAction, { type: "visit" | "titlecat" }>;
// A second click replaces an unconsumed destination for this login and environment only.
const pending = new Map<
  string,
  { action: BrowserRequest; expires: number; timer: ReturnType<typeof setTimeout> }
>();
const receivers = new Set<() => void>();
const lifetime = 4000;

function forget(key: string) {
  clearTimeout(pending.get(key)?.timer);
  pending.delete(key);
}

onTitlecatSessionReset(() => {
  for (const key of pending.keys()) forget(key);
  selectTitlecatSite(null);
});

export function requestWorkSite(
  environment: EnvironmentId,
  login: string | null,
  action: BrowserRequest,
) {
  const key = JSON.stringify([environment, login]);
  forget(key);
  pending.set(key, {
    action,
    expires: performance.now() + lifetime,
    timer: setTimeout(() => forget(key), lifetime),
  });
  for (const receive of receivers) receive();
}

export function receiveWorkSites(
  environment: EnvironmentId,
  login: string | null,
  visit: (action: BrowserRequest) => void,
) {
  const key = JSON.stringify([environment, login]);
  const receive = () => {
    const handoff = pending.get(key);
    if (!handoff) return;
    forget(key);
    if (performance.now() < handoff.expires) visit(handoff.action);
  };
  receivers.add(receive);
  receive();
  return () => {
    receivers.delete(receive);
  };
}

// The sidebar needs only the selected site, never a URL, page title or browser history.
let selected: EnvironmentId | null = null;
const listeners = new Set<() => void>();
export function selectTitlecatSite(environment: EnvironmentId | null) {
  if (selected === environment) return;
  selected = environment;
  for (const notify of listeners) notify();
}

export const titlecatSiteSelection = {
  subscribe(notify: () => void) {
    listeners.add(notify);
    return () => {
      listeners.delete(notify);
    };
  },
  current: () => selected,
};
