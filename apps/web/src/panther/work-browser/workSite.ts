import type { EnvironmentId, WorkBrowserAction } from "@t3tools/contracts";
import { isPrivateNetworkHost } from "@t3tools/shared/hostClassification";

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
type Handoff = {
  environment: EnvironmentId;
  login: string | null;
  action: BrowserRequest;
  time: number;
};

let next: Handoff | null = null;
const receivers = new Set<() => void>();

export function requestWorkSite(
  environment: EnvironmentId,
  login: string | null,
  action: BrowserRequest,
) {
  next = { environment, login, action, time: performance.now() };
  for (const receive of receivers) receive();
}

export function receiveWorkSites(
  environment: EnvironmentId,
  login: string | null,
  visit: (action: BrowserRequest) => void,
) {
  const receive = () => {
    const handoff = next;
    if (!handoff || handoff.environment !== environment || handoff.login !== login) return;
    next = null;
    if (performance.now() - handoff.time < 4000) visit(handoff.action);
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
