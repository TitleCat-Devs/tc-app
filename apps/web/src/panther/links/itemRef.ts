import { tsToParam } from "../slack/slackLogic";

// Ids are shared with every employee who sees the item, so each one comes from data that is the
// same in every mailbox and workspace, never from a per-account id such as Gmail's threadId.

export type KnownItemKind =
  | "email"
  | "slack-message"
  | "slack-conversation"
  | "crm-issue"
  | "crm-company"
  | "crm-person"
  | "calendar-event"
  | "sentry-issue";

/** Kinds Panther doesn't know yet arrive from newer clients and pass through unchanged. */
export type ItemKind = KnownItemKind | (string & {});

export interface ItemRef {
  readonly id: string;
  readonly kind: ItemKind;
  readonly title: string;
  /** An in-app path to the item, for kinds whose page can't be derived from the id. */
  readonly url?: string;
}

const MAX_ID = 300;
const MAX_TITLE = 200;

function itemRef(kind: KnownItemKind, id: string, title: string, url?: string): ItemRef | null {
  if (id.length > MAX_ID) return null;
  const trimmed = title.trim();
  return {
    id,
    kind,
    title: trimmed.length > MAX_TITLE ? `${trimmed.slice(0, MAX_TITLE - 1)}…` : trimmed,
    ...(url === undefined ? {} : { url }),
  };
}

const bare = (messageId: string) => messageId.trim().replace(/^<|>$/g, "");

/**
 * The thread's root RFC Message-ID. A mailbox that joined the thread late lacks its first message,
 * but the first entry of its earliest message's References still names the root.
 */
export function rootMessageId(
  messages: ReadonlyArray<{
    readonly messageId: string | undefined;
    readonly references: string | undefined;
  }>,
): string | null {
  const first = messages[0];
  if (first === undefined) return null;
  const root = first.references?.match(/<[^<>\s]+>/)?.[0] ?? first.messageId;
  return root ? bare(root) || null : null;
}

export function emailItemRef(
  messages: Parameters<typeof rootMessageId>[0],
  gmailThreadId: string,
  subject: string,
): ItemRef | null {
  const root = rootMessageId(messages);
  if (root === null) return null;
  return itemRef(
    "email",
    `email:${root}`,
    subject || "(no subject)",
    `/mail?${new URLSearchParams({ thread: gmailThreadId })}`,
  );
}

export const slackConversationRef = (channel: string, title: string) =>
  itemRef("slack-conversation", `slack:${channel}`, title);

export const slackMessageRef = (channel: string, ts: string, title: string) =>
  itemRef("slack-message", `slack:${channel}:${ts}`, title);

export const slackMessageId = (channel: string, ts: string) => `slack:${channel}:${ts}`;

export const crmIssueRef = (id: string, title: string) =>
  itemRef("crm-issue", `crm-issue:${id}`, title);
export const crmCompanyRef = (id: string, title: string) =>
  itemRef("crm-company", `crm-company:${id}`, title);
export const crmPersonRef = (id: string, title: string) =>
  itemRef("crm-person", `crm-person:${id}`, title);

export function calendarEventRef(event: {
  readonly id: string;
  readonly iCalUID?: string;
  readonly summary?: string;
}): ItemRef | null {
  if (!event.iCalUID) return null;
  return itemRef(
    "calendar-event",
    `calendar:${event.iCalUID}`,
    event.summary || "(No title)",
    `/calendar?${new URLSearchParams({ event: event.id })}`,
  );
}

export const presentRefs = (refs: ReadonlyArray<ItemRef | null | undefined>): ItemRef[] =>
  refs.filter((ref): ref is ItemRef => ref != null);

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
      if (prefix !== "slack" || !channel || !ts) return null;
      return `/slack?${new URLSearchParams({ c: channel, at: tsToParam(ts) })}`;
    }
    default:
      return null;
  }
}
