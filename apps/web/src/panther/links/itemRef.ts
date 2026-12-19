import { isRecordUuid, recordFromHref, recordId } from "../records/recordLinks";
import { SLACK_MESSAGE_ID, slackMessageId, tsToParam } from "../slack/slackLogic";

// Ids are shared with every employee who sees the item, so each one comes from data that is the
// same in every mailbox and workspace, never from a per-account id such as Gmail's threadId.

export type KnownItemKind =
  | "email"
  | "slack-message"
  | "slack-conversation"
  | "crm-issue"
  | "crm-draft"
  | "crm-company"
  | "crm-person"
  | "calendar-event"
  | "sentry-issue"
  | "shared-mail"
  | "granola-note"
  | "team-session"
  | "browser-context"
  | "titlecat-record";

/** Kinds Panther doesn't know yet arrive from newer clients and pass through unchanged. */
export type ItemKind = KnownItemKind | (string & {});

export interface ItemRef {
  readonly id: string;
  readonly kind: ItemKind;
  readonly staffWide?: boolean;
  /** Owner-side grouping only. Never use this as evidence of Slack access. */
  readonly slackRootId?: string;
  readonly title: string;
  /** An http(s) link, or an in-app path for kinds whose page can't be derived from the id. */
  readonly url?: string;
  /** What similar items share, such as `domain:acme.com`; the server learns prompts by it. */
  readonly group?: string;
  /** A short plain-text excerpt teammates see beside the title. */
  readonly snippet?: string;
}

/** The optional parts of a ref; an empty or missing value is left out. */
export interface ItemDetails {
  readonly group?: string | null | undefined;
  readonly snippet?: string | null | undefined;
}

const MAX_ID = 300;
const MAX_TITLE = 200;
const MAX_GROUP = 200;
const MAX_SNIPPET = 280;

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

/** Collapses whitespace and shortens to a snippet; null when nothing is left. */
function itemSnippet(text: string | null | undefined): string | null {
  const flat = text?.replace(/\s+/g, " ").trim() ?? "";
  return flat === "" ? null : clip(flat, MAX_SNIPPET);
}

function itemRef(
  kind: KnownItemKind,
  id: string,
  title: string,
  url?: string,
  details: ItemDetails = {},
): ItemRef | null {
  if (id.length > MAX_ID) return null;
  const group = details.group?.trim();
  const snippet = itemSnippet(details.snippet);
  return {
    id,
    kind,
    title: clip(title.trim(), MAX_TITLE),
    ...(url === undefined ? {} : { url }),
    ...(group && group.length <= MAX_GROUP ? { group } : {}),
    ...(snippet === null ? {} : { snippet }),
  };
}

export const companyGroup = (companyId: string | null | undefined) =>
  companyId ? `company:${companyId}` : null;
const channelGroup = (channel: string) => `channel:${channel}`;

// The Gmail presence check compares the delivered header verbatim, including case.
const EMAIL_ID = /^email:[\w!#$%&'*+/=?^`~-]+(?:\.[\w!#$%&'*+/=?^`~-]+)*@[\w-]+(?:\.[\w-]+)*$/;
export const isEmailItemId = (id: string) => id.length <= MAX_ID && EMAIL_ID.test(id);

function messageId(value: string | undefined) {
  const id = value?.match(/^[ \t]*<([^<>\s]+)>[ \t]*$/)?.[1];
  return id && isEmailItemId("email:" + id) ? id : null;
}

interface EmailIdentity {
  readonly messageId: string | undefined;
  readonly references: string | undefined;
  readonly labelIds?: readonly string[];
}

function deliveredMessageId(message: EmailIdentity) {
  if (
    message.labelIds?.some(
      (label) => !label || label.trim() !== label || label.toUpperCase() === "DRAFT",
    )
  )
    return null;
  return messageId(message.messageId);
}

// A 25-row Gmail page fits in a single 200-item presence query.
export const MAX_EMAIL_IDS = 8;

/** Keep the legacy root, then the newest delivered messages. References alone never add aliases. */
export function emailItemIds(ref: ItemRef | null, messages: readonly EmailIdentity[]) {
  if (!ref || !isEmailItemId(ref.id)) return [];
  const ids = new Set<string>();
  for (let i = messages.length - 1; i >= 0 && ids.size < MAX_EMAIL_IDS; i--) {
    const id = deliveredMessageId(messages[i]!);
    if (!id) continue;
    ids.add(ref.id);
    ids.add("email:" + id);
  }
  return [...ids];
}

/**
 * The thread's root RFC Message-ID. A mailbox that joined the thread late lacks its first message,
 * but the first entry of its earliest message's References still names the root.
 */
function rootMessageId(messages: readonly EmailIdentity[]): string | null {
  for (const message of messages) {
    const own = deliveredMessageId(message);
    if (own) return messageId(message.references?.match(/<[^<>\s]+>/)?.[0]) ?? own;
  }
  return null;
}

export function emailItemRef(
  messages: readonly EmailIdentity[],
  gmailThreadId: string,
  subject: string,
  details?: ItemDetails,
): ItemRef | null {
  const root = rootMessageId(messages);
  if (root === null) return null;
  return itemRef(
    "email",
    `email:${root}`,
    subject || "(no subject)",
    `/mail?${new URLSearchParams({ thread: gmailThreadId })}`,
    details,
  );
}

export function slackMessageRef(
  channel: string,
  ts: string,
  title: string,
  snippet?: string | null,
) {
  const id = slackMessageId(channel, ts);
  if (!id) return null;
  return itemRef("slack-message", id, title, undefined, {
    group: channelGroup(channel),
    snippet,
  });
}

function slackRoot(id: string, root: string | null | undefined) {
  const reply = SLACK_MESSAGE_ID.exec(id);
  const parent = root && SLACK_MESSAGE_ID.exec(root);
  return reply &&
    parent &&
    parent[1] === reply[1] &&
    parent[2]!.padStart(19, "0") < reply[2]!.padStart(19, "0")
    ? root
    : undefined;
}

/** Only the selected message and its Slack-confirmed parent, with no draft metadata. */
export function slackMessageLinks(
  channel: string,
  ts: string,
  threadTs: string | undefined,
  staffWide: boolean,
): ItemRef[] {
  const id = slackMessageId(channel, ts);
  if (!id) return [];
  const root = slackRoot(id, slackMessageId(channel, threadTs ?? null));
  return (root ? [id, root] : [id]).map((message) => ({
    id: message,
    ...(root && message === id ? { slackRootId: root } : {}),
    kind: "slack-message",
    title: "Slack message",
    ...(staffWide ? { staffWide: true } : {}),
  }));
}

/** `details.group` is `companyGroup` of the record's company, when known. */
export const crmIssueRef = (id: string, title: string, details?: ItemDetails) =>
  itemRef("crm-issue", `crm-issue:${id}`, title, undefined, details);
export const crmDraftRef = (id: string, title: string) =>
  itemRef("crm-draft", `crm-draft:${id}`, title, `/crm/drafts/${encodeURIComponent(id)}`);
export const crmCompanyRef = (id: string, title: string, snippet?: string | null) =>
  itemRef("crm-company", `crm-company:${id}`, title, undefined, {
    group: companyGroup(id),
    snippet,
  });
export const crmPersonRef = (id: string, title: string, details?: ItemDetails) =>
  itemRef("crm-person", `crm-person:${id}`, title, undefined, details);

export function calendarEventRef(
  event: {
    readonly id: string;
    readonly iCalUID?: string;
    readonly summary?: string;
    readonly htmlLink?: string;
    readonly organizer?: { readonly email?: string };
  },
  snippet?: string | null,
): ItemRef | null {
  if (!event.iCalUID) return null;
  const organizer = event.organizer?.email?.trim().toLowerCase();
  return itemRef(
    "calendar-event",
    `calendar:${event.iCalUID}`,
    event.summary || "(No title)",
    event.htmlLink ?? "/calendar",
    { group: organizer ? `organizer:${organizer}` : null, snippet },
  );
}

/** A Sentry issue, named by the numeric group id in its links; `url` is the issue's page. */
export const sentryIssueRef = (
  groupId: string,
  title: string,
  url: string,
  project: string | null,
  snippet?: string | null,
) =>
  itemRef("sentry-issue", `sentry:${groupId}`, title, url, {
    group: project ? `project:${project}` : null,
    snippet,
  });

const KIND_NOUNS: Partial<Record<ItemKind, string>> = {
  email: "email",
  "slack-message": "message",
  "slack-conversation": "conversation",
  "crm-issue": "issue",
  "crm-draft": "email draft",
  "crm-company": "company",
  "crm-person": "person",
  "calendar-event": "meeting",
  "sentry-issue": "Sentry issue",
  "shared-mail": "email",
  "granola-note": "meeting",
  "team-session": "session",
  "titlecat-record": "record",
  "browser-context": "Chrome context",
};

/** How copy names an item of this kind, such as "Sentry issue". */
export const itemKindNoun = (kind: ItemKind) => KIND_NOUNS[kind] ?? "item";

// The service returns this path only to its owner. Rebuild it without searches or draft ids.
function ownerMailPath({ kind, id, url }: ItemRef) {
  if (kind === "shared-mail" && url?.startsWith("/crm/threads/")) {
    const thread = url.slice("/crm/threads/".length);
    return isRecordUuid(thread) && id === "shared-mail:" + thread ? { url } : {};
  }
  if (!url?.startsWith("/mail?")) return {};
  const query = new URLSearchParams(url.slice(6));
  const threads = query.getAll("thread");
  const thread = threads[0];
  if (!thread || threads.length !== 1) return {};
  if (kind === "email" && !query.has("mailbox") && /^[0-9a-f]{1,16}$/i.test(thread))
    return { url: "/mail?thread=" + thread };
  if (kind === "shared-mail" && id === "shared-mail:" + thread && isRecordUuid(thread)) {
    const mailbox = query.get("mailbox") === "support" ? "support" : "crm";
    return { url: "/mail?" + new URLSearchParams({ mailbox, thread }) };
  }
  return {};
}

/** Only stable matching IDs and generic labels are visible to other mail and Slack readers. */
export function activityItem(item: ItemRef): ItemRef | null {
  const { kind, id } = item;
  if (kind === "crm-company" || kind === "crm-person" || (kind === "crm-issue" && item.staffWide))
    return item;
  if (kind === "email" && id.startsWith("email:"))
    return { id, kind, title: "Email conversation", ...ownerMailPath(item) };
  if (kind === "shared-mail" && id.startsWith("shared-mail:"))
    return { id, kind, title: "Shared conversation", ...ownerMailPath(item) };
  if (kind === "titlecat-record" && item.url) {
    const record = recordFromHref(item.url);
    if (record && recordId(record) === id) return { id, kind, title: item.title, url: item.url };
  }
  if (kind === "slack-conversation" && /^slack:[CDG][A-Z0-9]{1,31}$/.test(id))
    return { id, kind, title: "Slack conversation" };
  if (kind === "calendar-event" && /^calendar:[!-~]{1,250}$/.test(id))
    return { id, kind, title: "Calendar event" };
  if (kind === "granola-note" && /^granola:[\w-]{1,128}$/.test(id))
    return { id, kind, title: "Granola note", url: "/granola?note=" + id.slice(8) };
  if (kind === "sentry-issue" && /^sentry:[0-9]{1,20}$/.test(id))
    return { id, kind, title: "Sentry issue", ...(item.url ? { url: item.url } : {}) };
  if (kind === "slack-message" && SLACK_MESSAGE_ID.test(id)) {
    const root = slackRoot(id, item.slackRootId);
    return { id, kind, title: "Slack message", ...(root ? { slackRootId: root } : {}) };
  }
  return null;
}

export const presentRefs = (refs: ReadonlyArray<ItemRef | null | undefined>): ItemRef[] =>
  refs.filter((ref): ref is ItemRef => ref != null);

/** The item's page outside Panther, such as a Sentry issue; null for in-app items. */
export function externalItemUrl(ref: ItemRef): string | null {
  return ref.url && /^https?:\/\//i.test(ref.url) ? ref.url : null;
}

/** Where clicking an item goes: its stored path, or one built from the id. Null when neither. */
export function itemHref(ref: ItemRef): string | null {
  if (ref.url?.startsWith("/") && !ref.url.startsWith("//")) return ref.url;
  const [prefix, ...rest] = ref.id.split(":");
  const value = rest.join(":");
  switch (ref.kind) {
    case "crm-issue":
      return prefix === "crm-issue" ? `/crm/issues/${encodeURIComponent(value)}` : null;
    case "crm-company":
      return prefix === "crm-company" ? `/crm/companies/${encodeURIComponent(value)}` : null;
    case "crm-person":
      return prefix === "crm-person" ? `/crm/people/${encodeURIComponent(value)}` : null;
    case "slack-conversation":
      return prefix === "slack" ? `/slack?${new URLSearchParams({ c: value })}` : null;
    case "slack-message": {
      const [channel, ts] = rest;
      if (!SLACK_MESSAGE_ID.test(ref.id) || !channel || !ts) return null;
      return `/slack?${new URLSearchParams({ c: channel, at: tsToParam(ts) })}`;
    }
    case "calendar-event":
      return prefix === "calendar" ? "/calendar" : null;
    default:
      return null;
  }
}
