import { recordId, recordLabel, parseTitlecatRecordUrl } from "../records/recordLinks";
import { capturePageUrl, titlecatCommitmentRowUrl, titlecatRecordCaptureUrl } from "./captureUrl";

export const chromeItemQueryPath = "/api/panther-records/item-sessions";
export const chromeItemSessionPath = "/api/panther-records/session";
export const chromeItemLinksPath = "/api/panther-records/item-links";

export const chromeWorkSites = [
  "https://mail.google.com/*",
  "https://*.slack.com/*",
  "https://calendar.google.com/*",
  "https://notes.granola.ai/*",
  "https://app.granola.ai/*",
  "https://*.sentry.io/*",
];

export function isLinkedPublication(value: unknown): value is string {
  return typeof value === "string" && /^(?:thread|panther):[0-9a-f]{32}$/.test(value);
}

export function slackProfilePhoto(value: unknown) {
  if (typeof value !== "string" || value.length > 512) return undefined;
  const url = URL.parse(value);
  if (
    url?.protocol !== "https:" ||
    !["avatars.slack-edge.com", "ca.slack-edge.com"].includes(url.hostname) ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return undefined;
  return url.href;
}

export const gmailThreadId = /^[a-f0-9]{1,16}$/;
const emailAddress = /^[a-z0-9_.+%-]+@[a-z0-9.-]+$/i;
const slackMessage = /^slack:([CDG][A-Z0-9]{1,31}):([1-9][0-9]{0,11})\.([0-9]{6})$/;
const slackChannel = /^([CDG][A-Z0-9]{1,31})$/;

export type ChromeWebItem = {
  readonly key: string;
  readonly account?: string;
  readonly url: string;
  readonly title: string;
};

function isSlackHost(host: string) {
  return host.endsWith(".slack.com");
}

export function acceptsItemKey(page: URL, key: unknown): key is string {
  if (typeof key !== "string" || page.protocol !== "https:" || page.port) return false;
  switch (page.hostname) {
    case "app.titlecat.com": {
      if (!key.startsWith("titlecat-record:")) return false;
      const match = /^titlecat-record:([a-z-]+):([a-f0-9-]+)$/.exec(key);
      if (!match) return false;
      if (/^\/title-commitments\/?$/.test(page.pathname)) return match[1] === "commitment";
      const record = parseTitlecatRecordUrl(page.href);
      return record !== null && recordId(record) === key;
    }
    case "mail.google.com":
      return /^gmail(?:-message)?:[a-f0-9]{1,16}$/.test(key);
    case "calendar.google.com":
      return /^google-calendar:[\w+/-]{1,2046}={0,2}$/.test(key);
    case "notes.granola.ai":
    case "app.granola.ai":
      return (
        /^granola:[\w-]{1,128}$/.test(key) &&
        page.pathname.replace(/\/$/, "") === "/d/" + key.slice(8)
      );
    default:
      if (isSlackHost(page.hostname))
        return slackMessage.test(key) || /^slack-conversation:[CDG][A-Z0-9]{1,31}$/.test(key);
      return (
        (page.hostname === "sentry.io" || page.hostname.endsWith(".sentry.io")) &&
        /^sentry:[0-9]{1,20}$/.test(key) &&
        new RegExp(`^/(?:organizations/[^/]+/)?issues/${key.slice(7)}(?:/|$)`).test(page.pathname)
      );
  }
}

export function chromeItemAccount(page: URL, account: unknown) {
  return page.hostname === "mail.google.com" &&
    typeof account === "string" &&
    account.length <= 254 &&
    emailAddress.test(account)
    ? account.toLowerCase()
    : undefined;
}

export function recordWebItem(url: string): ChromeWebItem | null {
  const record = parseTitlecatRecordUrl(url);
  return record ? { key: recordId(record), url, title: recordLabel(record) } : null;
}

export function checkedWebItem(pageValue: unknown, candidate: Partial<ChromeWebItem>) {
  const page = capturePageUrl(pageValue);
  if (!page || !acceptsItemKey(page, candidate.key)) return null;
  const { key } = candidate;
  if (key.startsWith("titlecat-record:")) {
    const url = /^\/title-commitments\/?$/.test(page.pathname)
      ? titlecatCommitmentRowUrl(candidate.url)
      : titlecatRecordCaptureUrl(page.href);
    const item = url && recordWebItem(url);
    return item && item.key === key ? item : null;
  }
  const title = typeof candidate.title === "string" ? candidate.title.trim().slice(0, 512) : "";
  let url = page.origin + page.pathname;
  let account: string | undefined;
  let fallback: string;
  switch (page.hostname) {
    case "mail.google.com": {
      account = chromeItemAccount(page, candidate.account);
      const mailboxPath = /^\/mail(?:\/u\/\d+)?\/?$/.exec(page.pathname);
      if (!mailboxPath || !account) return null;
      url += "#all/" + key.slice(key.indexOf(":") + 1);
      fallback = key.startsWith("gmail-message:") ? "Gmail message" : "Gmail conversation";
      break;
    }
    case "calendar.google.com":
      url = page.origin + "/calendar/event?" + new URLSearchParams({ eid: key.slice(16) });
      fallback = "Calendar event";
      break;
    case "notes.granola.ai":
    case "app.granola.ai":
      fallback = "Granola note";
      break;
    default: {
      if (isSlackHost(page.hostname)) {
        const match = slackMessage.exec(key);
        const channel = match?.[1] ?? key.slice(19);
        if (!slackChannel.test(channel)) return null;
        url =
          "https://app.slack.com/archives/" + channel + (match ? `/p${match[2]}${match[3]}` : "");
        fallback = match ? "Slack message" : "Slack conversation";
      } else {
        url = page.origin + page.pathname.replace(/(\/issues\/\d+).*/, "$1/");
        fallback = "Sentry issue";
      }
    }
  }
  return { key, url, title: title || fallback, ...(account ? { account } : {}) };
}
