import {
  teamThreadAppPath,
  TITLECAT_ADMIN_HOSTNAME,
  TITLECAT_SLACK_HOSTNAME,
} from "../forkBrand.ts";
import { isWildcardHost } from "../hostClassification.ts";
import { isLoopbackHost } from "../preview.ts";

const SLACK_ARCHIVE_PATH = /^\/(?:archives|messages)\/([CDG][A-Z0-9]{1,31})(?:\/(p\d{7,18}))?\/?$/;
const SLACK_CLIENT_PATH = /^\/client(?:\/[TE][A-Z0-9]{1,31}(?:\/[^/]+(?:\/.*)?)?)?\/?$/;

export function slackArchiveTarget(path: string) {
  const [, channel, message] = SLACK_ARCHIVE_PATH.exec(path) ?? [];
  return channel ? { channel, message } : null;
}

export function workspaceUrl(address: string): URL | null {
  const parsed = URL.parse(address);
  if (
    !parsed ||
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.href.length > 8192
  )
    return null;
  const wrapped =
    parsed.origin === "https://slack-redir.net" && parsed.pathname === "/link"
      ? parsed.searchParams.get("url")
      : (parsed.origin === "https://www.google.com" ||
            parsed.origin === "https://calendar.google.com") &&
          parsed.pathname === "/url"
        ? (parsed.searchParams.get("q") ?? parsed.searchParams.get("url"))
        : undefined;
  if (wrapped === undefined) return parsed;
  const destination = wrapped && URL.parse(wrapped);
  return destination &&
    destination.protocol === "https:" &&
    !destination.username &&
    !destination.password
    ? destination
    : null;
}

export function slackWorkspaceUrl(address: string): URL | null {
  const url = workspaceUrl(address);
  if (!url || url.port) return null;
  if (url.hostname === "app.slack.com" && SLACK_CLIENT_PATH.test(url.pathname)) return url;
  const workspaceHost = /^[a-z0-9][a-z0-9-]*\.slack\.com$/.test(url.hostname);
  if (
    workspaceHost &&
    (SLACK_ARCHIVE_PATH.test(url.pathname) ||
      (url.hostname === TITLECAT_SLACK_HOSTNAME && url.pathname === "/"))
  )
    return url;
  return (url.hostname === "slack.com" || workspaceHost) && url.pathname === "/app_redirect"
    ? url
    : null;
}

export function browserChoiceUrl(address: string): URL | null {
  const url = workspaceUrl(address);
  if (
    !url ||
    isLoopbackHost(url.hostname) ||
    isWildcardHost(url.hostname) ||
    url.hostname === "meet.google.com" ||
    /\/(?:oauth2?|authorize|sso|saml|signin|sign-in|login)(?:\/|$)/i.test(url.pathname)
  )
    return null;
  const internal = workspaceLink(url);
  return internal && internal.section !== "slack" ? null : url;
}

// Only stable app destinations belong in panel state. Leave full web addresses in the native browser.
export function workspaceLink(url: URL) {
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  const path = url.pathname;
  if (url.hostname === TITLECAT_ADMIN_HOSTNAME) {
    const thread = teamThreadAppPath(url.href);
    if (thread) return { section: "sessions", href: thread } as const;
    if (/^\/internal\/crm\/?$/.test(path)) {
      const types = { issue: "issues", company: "companies", person: "people" } as const;
      const fields = Object.keys(types) as (keyof typeof types)[];
      const matches = fields.filter((key) => url.searchParams.has(key));
      const key = matches[0];
      if (!key && !url.search && !url.hash) return { section: "crm", href: "/crm" } as const;
      if (key && matches.length === 1 && url.searchParams.getAll(key).length === 1) {
        const id = url.searchParams.get(key)!;
        if (
          /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
          (key === "issue" && /^TIT-[1-9]\d{0,11}$/i.test(id))
        )
          return { section: "crm", href: "/crm/" + types[key] + "/" + id } as const;
      }
    }
  }
  if (slackWorkspaceUrl(url.href)) return { section: "slack", href: "/slack" } as const;
  if (
    (url.hostname === "calendar.google.com" &&
      (path === "/" || /^\/calendar(?:\/|$)/.test(path))) ||
    (url.hostname === "www.google.com" && /^\/calendar\/(?:u\/\d+\/)?event\/?$/.test(path))
  )
    return { section: "calendar", href: "/calendar" } as const;
  if (url.hostname === "mail.google.com" && /^\/mail(?:\/u\/\d+)?\/?$/.test(path) && !url.search) {
    const match =
      /^#(?:all|inbox|sent|starred|important|snoozed|spam|trash|(?:search|label|category)\/[^/?#]+)\/([\da-f]{1,16})$/i.exec(
        url.hash,
      );
    if (match) return { section: "mail", href: "/mail?thread=" + match[1] } as const;
    if (!url.hash || url.hash === "#inbox") return { section: "mail", href: "/mail" } as const;
  }
  if (url.hostname === "notes.granola.ai" || url.hostname === "app.granola.ai") {
    const note = /^\/d\/([\w-]{1,128})\/?$/.exec(path);
    if (note) return { section: "granola", href: "/granola?note=" + note[1] } as const;
  }
  return null;
}
