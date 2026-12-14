import { emailItemIds, emailItemRef } from "../links/itemRef";
import type { GmailLabel, GmailThread } from "./gmailApi";
import {
  decodeEncodedWords,
  decodeHtmlEntities,
  getHeader,
  gmailIdentity,
  type MailAddress,
  parseAddressList,
} from "./mime";

export function newerRevision(candidate: string, previous: string) {
  // Gmail history IDs are decimal uint64 strings, outside Number's exact range.
  return (
    candidate.length > previous.length ||
    (candidate.length === previous.length && candidate > previous)
  );
}

export const ALL_MAIL = "ALL";

export const SYSTEM_FOLDERS = [
  { id: "INBOX", name: "Inbox" },
  { id: "STARRED", name: "Starred" },
  { id: "SENT", name: "Sent" },
  { id: "DRAFT", name: "Drafts" },
  { id: ALL_MAIL, name: "All Mail" },
  { id: "SPAM", name: "Spam" },
  { id: "TRASH", name: "Trash" },
] as const;

export type MailView =
  | { readonly kind: "label"; readonly labelId: string }
  | { readonly kind: "search"; readonly q: string };

export function threadListQuery(view: MailView) {
  if (view.kind === "search") return { q: view.q };
  if (view.labelId === ALL_MAIL) return {};
  return {
    labelIds: [view.labelId],
    includeSpamTrash: view.labelId === "SPAM" || view.labelId === "TRASH",
  };
}

/** Whether a thread with these labels still belongs in the list it is shown in. */
export function belongsInView(view: MailView, labelIds: readonly string[]) {
  if (view.kind === "search") return true;
  const trashed = labelIds.includes("TRASH") || labelIds.includes("SPAM");
  if (view.labelId === ALL_MAIL) return !trashed;
  if (view.labelId !== "TRASH" && view.labelId !== "SPAM" && trashed) return false;
  return labelIds.includes(view.labelId);
}

export interface ThreadSummary {
  readonly id: string;
  readonly itemIds: readonly string[];
  readonly historyId: string;
  readonly messageLabels?: readonly { readonly id: string; readonly labelIds: readonly string[] }[];
  readonly subject: string;
  readonly participants: string;
  /** Whose initials the row shows: the latest sender who isn't me, else the latest recipient. */
  readonly avatar: MailAddress | null;
  readonly messageCount: number;
  readonly snippet: string;
  readonly date: number;
  readonly labelIds: readonly string[];
  readonly hasAttachment: boolean;
  readonly lastMessageId: string;
  /** A row can discard directly only when it represents one unambiguous Gmail draft. */
  readonly draftMessageId?: string;
}

export function isUnread(labelIds: readonly string[]) {
  return labelIds.includes("UNREAD");
}

export function sameMailLocation(
  current: URLSearchParams,
  next: Readonly<Record<string, unknown>>,
) {
  const same = (key: string) => String(next[key] ?? "") === (current.get(key) ?? "");
  return (
    same("mailbox") && same("thread") && (!!current.get("thread") || (same("label") && same("q")))
  );
}

function firstName(name: string) {
  return name.split(/\s+/)[0] ?? name;
}

export function gmailThreadRef(messages: Parameters<typeof emailItemRef>[0], threadId: string) {
  return emailItemRef(messages, threadId, "Gmail conversation");
}

/** Gmail's list row: senders ("me, Jordan, Priya"), latest snippet and the union of labels. */
export function summarizeThread(
  thread: GmailThread,
  myEmail: string,
  folder?: "TRASH" | "SPAM",
): ThreadSummary {
  const all = thread.messages ?? [];
  // One trashed message can share a Gmail thread with a new inbox reply.
  const selected = all.filter(({ labelIds }) =>
    folder
      ? labelIds?.includes(folder)
      : !labelIds?.includes("TRASH") && !labelIds?.includes("SPAM"),
  );
  const messages = selected.length ? selected : all;
  const visible = messages.filter((message) => !message.labelIds?.includes("DRAFT"));
  const last = messages.at(-1);
  const lastVisible = visible.at(-1) ?? last;
  const me = myEmail.toLowerCase();
  const senders: { readonly key: string; readonly label: string; readonly short: string }[] = [];
  let avatar: MailAddress | null = null;
  for (const message of visible) {
    const from = parseAddressList(getHeader(message.payload, "From"))[0];
    if (!from) continue;
    const key = from.email.toLowerCase();
    if (key !== me) avatar = from;
    if (senders.some((sender) => sender.key === key)) continue;
    const mine = key === me;
    const label = mine ? "me" : from.name || from.email;
    senders.push({ key, label, short: mine ? "me" : firstName(label) });
  }
  const drafts = messages.filter((message) => message.labelIds?.includes("DRAFT"));
  const hasDraft = drafts.length > 0;
  const names = senders.length === 1 ? [senders[0]!.label] : senders.map((sender) => sender.short);
  const participants = [names.join(", "), hasDraft ? "Draft" : ""].filter(Boolean).join(", ");
  const labelIds = [...new Set(messages.flatMap((message) => message.labelIds ?? []))];
  const subject = decodeEncodedWords(getHeader(messages[0]?.payload, "Subject") ?? "");
  const identities = visible.map(gmailIdentity);
  const ref = gmailThreadRef(identities, thread.id);
  return {
    id: thread.id,
    itemIds: emailItemIds(ref, identities),
    historyId: thread.historyId ?? "",
    ...(messages.length > 1 && messages.length <= 100 && !hasDraft
      ? { messageLabels: messages.map(({ id, labelIds }) => ({ id, labelIds: labelIds ?? [] })) }
      : {}),
    subject,
    participants: participants || "(no sender)",
    avatar: avatar ?? parseAddressList(getHeader(lastVisible?.payload, "To"))[0] ?? null,
    messageCount: visible.length,
    snippet: decodeHtmlEntities(lastVisible?.snippet ?? thread.snippet ?? ""),
    date: Number(lastVisible?.internalDate ?? 0),
    labelIds,
    hasAttachment: messages.some(
      (message) => message.payload?.mimeType?.toLowerCase() === "multipart/mixed",
    ),
    lastMessageId: last?.id ?? "",
    ...(drafts.length === 1 ? { draftMessageId: drafts[0]!.id } : {}),
  };
}

/** A view's loaded thread list: the first page plus any pages loaded after it. */
export interface ThreadPage {
  readonly view: MailView;
  readonly threads: readonly ThreadSummary[];
  readonly nextPageToken: string | undefined;
  /** Mailbox revision at which Gmail verified membership of every loaded page. */
  readonly verifiedHistoryId?: string;
  /** When the first page was read; list dates are relative to it. */
  readonly fetchedAt: number;
}

/** Every row and the continuation token must come from the same Gmail listing. */
export function verifiedPage(
  previous: ThreadPage | undefined,
  fresh: Omit<ThreadPage, "fetchedAt">,
  fetchedAt: number,
): ThreadPage {
  if (
    previous &&
    previous.verifiedHistoryId === fresh.verifiedHistoryId &&
    previous.nextPageToken === fresh.nextPageToken &&
    previous.threads.length === fresh.threads.length &&
    fresh.threads.every((thread, index) => thread === previous.threads[index]) &&
    new Date(fetchedAt).toDateString() === new Date(previous.fetchedAt).toDateString()
  )
    return previous;
  return { ...fresh, fetchedAt };
}

export interface LabelChange {
  readonly add: readonly string[];
  readonly remove: readonly string[];
}

export function applyLabelChange(labelIds: readonly string[], change: LabelChange) {
  const next = labelIds.filter((label) => !change.remove.includes(label));
  for (const label of change.add) if (!next.includes(label)) next.push(label);
  return next;
}

/** The part of a change that actually alters `labelIds`, so a rollback undoes only that. */
export function effectiveChange(labelIds: readonly string[], change: LabelChange): LabelChange {
  return {
    add: change.add.filter((label) => !labelIds.includes(label)),
    remove: change.remove.filter((label) => labelIds.includes(label)),
  };
}

export function invertChange(change: LabelChange): LabelChange {
  return { add: change.remove, remove: change.add };
}

/** Per-label change in unread-thread counts when a thread's labels go from `before` to `after`. */
export function unreadCountDelta(before: readonly string[], after: readonly string[]) {
  const delta = new Map<string, number>();
  const count = (labels: readonly string[], sign: number) => {
    if (!isUnread(labels)) return;
    for (const label of labels) delta.set(label, (delta.get(label) ?? 0) + sign);
  };
  count(before, -1);
  count(after, 1);
  for (const [label, value] of delta) if (value === 0) delta.delete(label);
  return delta;
}

/** Exact Gmail thread counts. A partial source may only know a lower bound. */
export interface UnreadCount {
  readonly count: number;
  readonly more: boolean;
}

/** Sidebar badge for an unread count, or null when nothing is unread. */
export function unreadBadge(unread: UnreadCount | undefined) {
  if (!unread || (unread.count === 0 && !unread.more)) return null;
  return unread.more || unread.count > 99 ? "99+" : String(unread.count);
}

/** Applies an optimistic change; counts past one page stay as they are until the next refresh. */
export function applyUnreadDelta(
  unread: ReadonlyMap<string, UnreadCount>,
  delta: ReadonlyMap<string, number>,
) {
  if (delta.size === 0) return unread;
  const next = new Map(unread);
  for (const [labelId, change] of delta) {
    const entry = next.get(labelId);
    if (entry && !entry.more) {
      next.set(labelId, { count: Math.max(0, entry.count + change), more: false });
    }
  }
  return next;
}

export function userLabelsForList(labels: readonly GmailLabel[]) {
  return labels
    .filter((label) => label.type === "user" && label.labelListVisibility !== "labelHide")
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

export interface MailLabelNode {
  readonly name: string;
  readonly path: string;
  readonly children: Map<string, MailLabelNode>;
  label?: GmailLabel;
}

// Gmail gives each label its own ID. A path prefix may have no label or be hidden.
export function mailLabelTree(labels: readonly GmailLabel[]) {
  const roots = new Map<string, MailLabelNode>();
  for (const label of labels) {
    let siblings = roots;
    let path = "";
    const parts = label.name.split("/");
    for (const name of parts.every(Boolean) ? parts : [label.name]) {
      path = path ? `${path}/${name}` : name;
      let node = siblings.get(name);
      if (!node) {
        node = { name, path, children: new Map() };
        siblings.set(name, node);
      }
      if (path === label.name) node.label = label;
      siblings = node.children;
    }
  }
  return [...roots.values()];
}

export function shortLabelName(name: string) {
  return name.slice(name.lastIndexOf("/") + 1) || name;
}

export function formatListDate(timestamp: number, now: Date) {
  const date = new Date(timestamp);
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  return date.toLocaleDateString(undefined, { year: "numeric", month: "numeric", day: "numeric" });
}
