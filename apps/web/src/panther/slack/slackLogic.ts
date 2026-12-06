import type {
  SlackAttachment,
  SlackBot,
  SlackConversation,
  SlackMessage,
  SlackUser,
} from "./slackApi";

/** Slack timestamps are `seconds.micros` strings; compare them without float rounding. */
export function compareTs(a: string, b: string): number {
  const [aSeconds = "0", aMicros = ""] = a.split(".");
  const [bSeconds = "0", bMicros = ""] = b.split(".");
  if (aSeconds.length !== bSeconds.length) return aSeconds.length - bSeconds.length;
  if (aSeconds !== bSeconds) return aSeconds < bSeconds ? -1 : 1;
  const aPadded = aMicros.padEnd(6, "0");
  const bPadded = bMicros.padEnd(6, "0");
  return aPadded === bPadded ? 0 : aPadded < bPadded ? -1 : 1;
}

export const tsToDate = (ts: string) => new Date(Number(ts.split(".")[0]) * 1000);

/** Merges fetched messages into the loaded list, newest last, the fetched copy winning. */
export function mergeMessages(
  current: ReadonlyArray<SlackMessage>,
  incoming: ReadonlyArray<SlackMessage>,
): SlackMessage[] {
  const byTs = new Map(current.map((message) => [message.ts, message]));
  for (const message of incoming) byTs.set(message.ts, message);
  return [...byTs.values()].sort((a, b) => compareTs(a.ts, b.ts));
}

/**
 * Applies a refetch of the newest page: messages inside the page's time range are replaced, so
 * edits, reactions and deletions there show up, and older loaded history is kept.
 */
export function applyNewestPage(
  current: ReadonlyArray<SlackMessage>,
  page: ReadonlyArray<SlackMessage>,
  hasMore: boolean,
): SlackMessage[] {
  if (page.length === 0) return hasMore ? [...current] : [];
  const oldest = page.reduce(
    (min, message) => (compareTs(message.ts, min) < 0 ? message.ts : min),
    page[0]!.ts,
  );
  const kept = current.filter((message) => compareTs(message.ts, oldest) < 0);
  return mergeMessages(hasMore ? kept : [], page);
}

export type StreamRow =
  | { readonly kind: "day"; readonly key: string; readonly label: string }
  | { readonly kind: "unread"; readonly key: "unread" }
  | {
      readonly kind: "message";
      readonly key: string;
      readonly message: SlackMessage;
      readonly grouped: boolean;
    };

const GROUP_WINDOW_SECONDS = 5 * 60;
const UNGROUPED_SUBTYPES = new Set([
  "channel_join",
  "channel_leave",
  "channel_topic",
  "channel_purpose",
  "channel_name",
  "group_join",
  "group_leave",
]);

const authorKey = (message: SlackMessage) =>
  message.user ?? message.bot_id ?? message.username ?? "unknown";

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

export function dayLabel(date: Date, now: Date): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/**
 * Turns messages (oldest first) into list rows: a divider per day, an unread divider before the
 * first message after `lastReadTs`, and `grouped` for a follow-up from the same author within
 * five minutes, which renders without the avatar and name.
 */
export function buildStreamRows(
  messages: ReadonlyArray<SlackMessage>,
  options: { readonly lastReadTs: string | null; readonly myUserId: string; readonly now: Date },
): StreamRow[] {
  const rows: StreamRow[] = [];
  let previous: SlackMessage | null = null;
  let previousDay = "";
  let unreadPlaced = options.lastReadTs === null;
  for (const message of messages) {
    const date = tsToDate(message.ts);
    const day = dayKey(date);
    let breaksGroup = false;
    if (day !== previousDay) {
      rows.push({ kind: "day", key: `day-${day}`, label: dayLabel(date, options.now) });
      previousDay = day;
      breaksGroup = true;
    }
    if (
      !unreadPlaced &&
      compareTs(message.ts, options.lastReadTs!) > 0 &&
      message.user !== options.myUserId
    ) {
      rows.push({ kind: "unread", key: "unread" });
      unreadPlaced = true;
      breaksGroup = true;
    }
    const grouped =
      !breaksGroup &&
      previous !== null &&
      authorKey(previous) === authorKey(message) &&
      !UNGROUPED_SUBTYPES.has(message.subtype ?? "") &&
      !UNGROUPED_SUBTYPES.has(previous.subtype ?? "") &&
      tsToDate(message.ts).getTime() - tsToDate(previous.ts).getTime() <=
        GROUP_WINDOW_SECONDS * 1000;
    rows.push({ kind: "message", key: message.ts, message, grouped });
    previous = message;
  }
  return rows;
}

/**
 * A conversation is unread when its newest message is after the locally stored last-read mark.
 * With no mark yet it counts as read: the first visit seeds marks instead of flagging everything.
 */
export function isUnread(latestTs: string | undefined, lastReadTs: string | undefined): boolean {
  if (latestTs === undefined || lastReadTs === undefined) return false;
  return compareTs(latestTs, lastReadTs) > 0;
}

/** Marks to store for conversations seen for the first time, at their current newest message. */
export function seedReadMarks(
  latest: ReadonlyMap<string, string>,
  marks: Readonly<Record<string, string>>,
): Record<string, string> {
  const seeded: Record<string, string> = {};
  for (const [conversation, ts] of latest) {
    if (marks[conversation] === undefined) seeded[conversation] = ts;
  }
  return seeded;
}

export function userDisplayName(user: SlackUser | undefined): string | undefined {
  if (user === undefined) return undefined;
  return user.profile?.display_name || user.profile?.real_name || user.real_name || user.name;
}

/** Slackbot's fixed user ID; users.list doesn't return it, so it never resolves like a person. */
export const SLACKBOT_ID = "USLACKBOT";

/** A person's name for display, never their raw ID: unresolved users read "Unknown user". */
export function userLabel(id: string | undefined, users: ReadonlyMap<string, SlackUser>): string {
  if (id === SLACKBOT_ID) return "Slackbot";
  return userDisplayName(id === undefined ? undefined : users.get(id)) ?? "Unknown user";
}

export function conversationName(
  conversation: SlackConversation,
  users: ReadonlyMap<string, SlackUser>,
  myUserId: string,
): string {
  if (conversation.is_im) {
    if (conversation.user === myUserId)
      return `${userDisplayName(users.get(myUserId)) ?? "You"} (you)`;
    return userLabel(conversation.user, users);
  }
  if (conversation.is_mpim) {
    // Group DM names look like `mpdm-ana--bo--cy-1`.
    const handles = (conversation.name ?? "")
      .replace(/^mpdm-/, "")
      .replace(/-\d+$/, "")
      .split("--");
    const me = users.get(myUserId)?.name;
    const byHandle = new Map([...users.values()].map((user) => [user.name, user]));
    return handles
      .filter((handle) => handle !== me)
      .map((handle) => userDisplayName(byHandle.get(handle)) ?? handle)
      .join(", ");
  }
  return conversation.name ?? "channel";
}

/** DM partners and message authors to look up with users.info because users.list missed them. */
export function unresolvedUserIds(
  ids: Iterable<string | undefined>,
  users: ReadonlyMap<string, SlackUser>,
): string[] {
  const missing = new Set<string>();
  for (const id of ids) {
    if (id !== undefined && id !== SLACKBOT_ID && /^[UW][A-Z0-9]+$/.test(id) && !users.has(id))
      missing.add(id);
  }
  return [...missing];
}

export interface SidebarGroupsInput {
  readonly conversations: ReadonlyArray<SlackConversation>;
  readonly name: (conversation: SlackConversation) => string;
  readonly latest: ReadonlyMap<string, string>;
  readonly unread: ReadonlySet<string>;
  readonly currentId: string | null;
  readonly collapsed: { readonly channels: boolean; readonly dms: boolean };
  readonly showAllDms: boolean;
  readonly dmLimit: number;
}

export interface SidebarGroups {
  readonly channels: ReadonlyArray<SlackConversation>;
  readonly dms: ReadonlyArray<SlackConversation>;
  readonly totalDms: number;
  /** DMs hidden by the recent-DM limit (not by collapsing), offered as "Show all". */
  readonly hiddenDms: number;
}

/**
 * The sidebar's rows. Channels sort by name and DMs by most recent message, like Slack. A
 * collapsed group keeps only unread and current rows; an open DM group shows the most recent
 * `dmLimit` plus any unread or current DM until "Show all".
 */
export function sidebarGroups(input: SidebarGroupsInput): SidebarGroups {
  const keep = (conversation: SlackConversation) =>
    conversation.id === input.currentId || input.unread.has(conversation.id);
  const channels = input.conversations
    .filter((conversation) => !conversation.is_im && !conversation.is_mpim)
    .toSorted((a, b) => input.name(a).localeCompare(input.name(b)));
  const dms = input.conversations
    .filter((conversation) => conversation.is_im || conversation.is_mpim)
    .toSorted((a, b) => {
      const aTs = input.latest.get(a.id);
      const bTs = input.latest.get(b.id);
      if (aTs !== undefined && bTs !== undefined && aTs !== bTs) return compareTs(bTs, aTs);
      if (aTs !== bTs) return aTs === undefined ? 1 : -1;
      return input.name(a).localeCompare(input.name(b));
    });
  const visibleDms = input.collapsed.dms
    ? dms.filter(keep)
    : input.showAllDms
      ? dms
      : dms.filter((conversation, index) => index < input.dmLimit || keep(conversation));
  return {
    channels: input.collapsed.channels ? channels.filter(keep) : channels,
    dms: visibleDms,
    totalDms: dms.length,
    hiddenDms: input.collapsed.dms ? 0 : dms.length - visibleDms.length,
  };
}

/** Slack message timestamps in URLs, written like Slack permalinks (`p` + digits, no dot). */
export function tsToParam(ts: string): string {
  const [seconds = "0", micros = ""] = ts.split(".");
  return `p${seconds}${micros.padEnd(6, "0")}`;
}

export function tsFromParam(param: unknown): string | null {
  if (typeof param !== "string") return null;
  const permalink = /^p(\d{1,12})(\d{6})$/.exec(param);
  if (permalink !== null) return `${permalink[1]}.${permalink[2]}`;
  return /^\d{1,12}\.\d{1,6}$/.test(param) ? param : null;
}

export interface AutocompleteQuery {
  readonly trigger: "@" | "#" | ":";
  readonly query: string;
  readonly start: number;
}

/** The `@name`, `#channel` or `:emoji` being typed at the caret, if any. */
export function autocompleteAt(text: string, caret: number): AutocompleteQuery | null {
  const match = /(^|[\s(])([@#:])([\p{L}\p{N}._+'-]*)$/u.exec(text.slice(0, caret));
  if (match === null) return null;
  const trigger = match[2] as AutocompleteQuery["trigger"];
  if (trigger === ":" && match[3]!.length < 2) return null;
  return { trigger, query: match[3]!, start: caret - match[3]!.length - 1 };
}

export interface ComposerToken {
  readonly label: string;
  readonly token: string;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Slack text for a composer draft: `&`, `<`, `>` escaped, and the `@Name` / `#channel` labels the
 * user picked from autocomplete turned into `<@U…>` / `<#C…>` references.
 */
export function encodeOutgoing(text: string, tokens: ReadonlyArray<ComposerToken>): string {
  let encoded = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const sorted = [...tokens].sort((a, b) => b.label.length - a.label.length);
  for (const { label, token } of sorted) {
    const escaped = label.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    encoded = encoded.replace(
      new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(escaped)}(?![\\p{L}\\p{N}_])`, "gu"),
      (_match, prefix: string) => `${prefix}${token}`,
    );
  }
  return encoded;
}

/** Undoes encodeOutgoing's entity escaping so a sent message can be edited as typed. */
export function decodeForEditing(
  text: string,
  names: {
    readonly user: (id: string) => string | undefined;
    readonly channel: (id: string) => string | undefined;
  },
): { readonly text: string; readonly tokens: ComposerToken[] } {
  const tokens: ComposerToken[] = [];
  const replaced = text.replace(
    /<([@#])([A-Z0-9]+)(?:\|([^>]*))?>/g,
    (whole, sigil: string, id: string, label?: string) => {
      const name = (sigil === "@" ? names.user(id) : names.channel(id)) ?? label;
      if (name === undefined) return whole;
      const tokenLabel = `${sigil}${name}`;
      tokens.push({ label: tokenLabel, token: `<${sigil}${id}>` });
      return tokenLabel;
    },
  );
  return {
    text: replaced.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"),
    tokens,
  };
}

/** The thread a search result belongs to, read from its permalink's `thread_ts`. */
export function threadTsFromPermalink(permalink: string | undefined): string | null {
  if (permalink === undefined) return null;
  try {
    return new URL(permalink).searchParams.get("thread_ts");
  } catch {
    return null;
  }
}

/** Link previews Slack attached for URLs in the message; these render as cards, not quotes. */
const isLinkUnfurl = (attachment: SlackAttachment) =>
  attachment.from_url !== undefined || attachment.original_url !== undefined;

/**
 * The mrkdwn to show for a message. Bots often put the real content in blocks or attachments and
 * keep `text` as a notification fallback, so those win when present.
 */
export function messageBodies(message: SlackMessage): string[] {
  const blockText = (message.blocks ?? []).flatMap((block) => {
    if (block.type === "section") {
      return [block.text?.text, ...(block.fields ?? []).map((field) => field.text)].filter(
        (text): text is string => !!text,
      );
    }
    if (block.type === "header") return block.text?.text ? [`*${block.text.text}*`] : [];
    if (block.type === "context") {
      return [
        (block.elements ?? [])
          .map((element) => element.text)
          .filter(Boolean)
          .join("  "),
      ].filter(Boolean);
    }
    return [];
  });
  const bodies = blockText.length > 0 ? blockText : message.text ? [message.text] : [];
  for (const attachment of message.attachments ?? []) {
    if (isLinkUnfurl(attachment)) continue;
    const parts = [
      attachment.pretext,
      attachment.author_name,
      attachment.title_link && attachment.title
        ? `*<${attachment.title_link}|${attachment.title}>*`
        : attachment.title && `*${attachment.title}*`,
      attachment.text,
      ...(attachment.fields ?? []).map((field) => `*${field.title ?? ""}*\n${field.value ?? ""}`),
      attachment.footer,
    ].filter((part): part is string => !!part);
    const text = parts.length > 0 ? parts.join("\n") : attachment.fallback;
    if (text) bodies.push(text.replace(/^/gm, "&gt; "));
  }
  return bodies;
}

export function linkUnfurls(message: SlackMessage): SlackAttachment[] {
  return (message.attachments ?? []).filter(isLinkUnfurl);
}

export function formatFileSize(bytes: number | undefined): string | undefined {
  if (bytes === undefined) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface MessageAuthor {
  readonly name: string;
  readonly image: string | undefined;
  readonly isBot: boolean;
}

export function messageAuthor(
  message: SlackMessage,
  users: ReadonlyMap<string, SlackUser>,
  bots: ReadonlyMap<string, SlackBot> = new Map(),
): MessageAuthor {
  const user = message.user === undefined ? undefined : users.get(message.user);
  if (user !== undefined && message.bot_id === undefined) {
    return {
      name: userDisplayName(user) ?? user.name,
      image: user.profile?.image_48,
      isBot: user.is_bot === true,
    };
  }
  const bot = message.bot_id === undefined ? undefined : bots.get(message.bot_id);
  return {
    name:
      message.username ??
      message.bot_profile?.name ??
      bot?.name ??
      userDisplayName(user) ??
      (message.bot_id !== undefined && message.user === undefined
        ? "App"
        : userLabel(message.user, users)),
    image:
      message.icons?.image_48 ??
      message.bot_profile?.icons?.image_48 ??
      bot?.icons?.image_48 ??
      user?.profile?.image_48,
    isBot: message.bot_id !== undefined || user?.is_bot === true || message.user === SLACKBOT_ID,
  };
}

/** The timestamp just before `ts`: a read mark there leaves that message and later ones unread. */
export function tsBefore(ts: string): string {
  const [seconds = "0", micros = "0"] = ts.split(".");
  const value = Number(micros.padEnd(6, "0"));
  return value === 0
    ? `${Number(seconds) - 1}.999999`
    : `${seconds}.${String(value - 1).padStart(6, "0")}`;
}
