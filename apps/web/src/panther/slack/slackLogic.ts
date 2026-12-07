import { blocksToMrkdwn } from "./blockKit";
import type {
  SlackAttachment,
  SlackBot,
  SlackConversation,
  SlackFile,
  SlackHuddleRoom,
  SlackMessage,
  SlackReaction,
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
      /** Joins (or leaves) right after this one, which Slack shows on its line. */
      readonly merged?: ReadonlyArray<SlackMessage>;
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

const JOIN_SUBTYPES = new Set(["channel_join", "group_join"]);
const LEAVE_SUBTYPES = new Set(["channel_leave", "group_leave"]);

/** "join" or "leave" for membership notices, which Slack collapses into one line when consecutive. */
export function membershipKind(message: SlackMessage): "join" | "leave" | null {
  const subtype = message.subtype ?? "";
  if (JOIN_SUBTYPES.has(subtype)) return "join";
  return LEAVE_SUBTYPES.has(subtype) ? "leave" : null;
}

const authorKey = (message: SlackMessage) =>
  message.user ?? message.bot_id ?? message.username ?? "unknown";

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

export function dayLabel(date: Date, now: Date): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  })
    .formatToParts(date)
    .map((part) => (part.type === "day" ? ordinal(date.getDate()) : part.value))
    .join("");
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
  let membership = null as { kind: "join" | "leave"; merged: SlackMessage[] } | null;
  for (const message of messages) {
    const kind = membershipKind(message);
    // Slack folds consecutive joins into the first one's line, even across days.
    if (kind !== null && membership?.kind === kind) {
      membership.merged.push(message);
      previous = message;
      continue;
    }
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
    if (kind === null) {
      membership = null;
      rows.push({ kind: "message", key: message.ts, message, grouped });
    } else {
      membership = { kind, merged: [] };
      rows.push({ kind: "message", key: message.ts, message, grouped, merged: membership.merged });
    }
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

/**
 * Slack's built-in users, Slackbot and "Slack" (system notices). users.list doesn't return them
 * and they aren't flagged as bots, so they're known by their fixed IDs.
 */
const SLACK_SYSTEM_USERS: ReadonlyMap<string, string> = new Map([
  ["USLACKBOT", "Slackbot"],
  ["USLACK", "Slack"],
]);

export const isSlackSystemUser = (id: string | undefined) =>
  id !== undefined && SLACK_SYSTEM_USERS.has(id);

/** A person's name for display, never their raw ID: unresolved users read "Unknown user". */
export function userLabel(id: string | undefined, users: ReadonlyMap<string, SlackUser>): string {
  const system = id === undefined ? undefined : SLACK_SYSTEM_USERS.get(id);
  if (system !== undefined) return system;
  return userDisplayName(id === undefined ? undefined : users.get(id)) ?? "Unknown user";
}

/** Group DMs list their members by handle in their name: `mpdm-ana--bo--cy-1`. */
export const mpimHandles = (conversation: SlackConversation) =>
  (conversation.name ?? "")
    .replace(/^mpdm-/, "")
    .replace(/-\d+$/, "")
    .split("--");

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
    const me = users.get(myUserId)?.name;
    const byHandle = new Map([...users.values()].map((user) => [user.name, user]));
    return mpimHandles(conversation)
      .filter((handle) => handle !== me)
      .map((handle) => userDisplayName(byHandle.get(handle)) ?? handle)
      .toSorted((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
      .join(", ");
  }
  return conversation.name ?? "channel";
}

/** `#name` for a channel, the plain name for a direct message. */
export function conversationTitle(
  conversation: SlackConversation,
  users: ReadonlyMap<string, SlackUser>,
  myUserId: string,
): string {
  const name = conversationName(conversation, users, myUserId);
  return conversation.is_im || conversation.is_mpim ? name : `#${name}`;
}

/** DM partners and message authors to look up with users.info because users.list missed them. */
export function unresolvedUserIds(
  ids: Iterable<string | undefined>,
  users: ReadonlyMap<string, SlackUser>,
): string[] {
  const missing = new Set<string>();
  for (const id of ids) {
    if (id !== undefined && !isSlackSystemUser(id) && /^[UW][A-Z0-9]+$/.test(id) && !users.has(id))
      missing.add(id);
  }
  return [...missing];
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
  return URL.parse(permalink)?.searchParams.get("thread_ts") ?? null;
}

/** Link previews Slack attached for URLs in the message; these render as cards, not quotes. */
export const isLinkUnfurl = (attachment: SlackAttachment) =>
  attachment.from_url !== undefined || attachment.original_url !== undefined;

/**
 * A message's content as mrkdwn, for agent prompts and mention checks. Bots often put the real
 * content in blocks or attachments and keep `text` as a notification fallback, so those win.
 */
export function messageBodies(message: SlackMessage): string[] {
  const blockText = blocksToMrkdwn(message.blocks);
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
      ...blocksToMrkdwn(attachment.blocks),
      attachment.footer,
    ].filter((part): part is string => !!part);
    const text = parts.length > 0 ? parts.join("\n") : attachment.fallback;
    if (text) bodies.push(text.replace(/^/gm, "&gt; "));
  }
  return bodies;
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
  // A person's message sent through an app (like Panther, via TitleCat Admin) still carries the
  // app's bot_profile; Slack shows the person, and only true bot messages as the app.
  if (user !== undefined && (message.bot_id === undefined || message.subtype !== "bot_message")) {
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
    isBot: message.bot_id !== undefined || user?.is_bot === true || isSlackSystemUser(message.user),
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

const ordinal = (day: number) => {
  const tens = day % 100;
  if (tens >= 11 && tens <= 13) return `${day}th`;
  return `${day}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ?? "th"}`;
};

/** When a status clears, like Slack: "Until Tue, December 8th, 11:00 AM", or "Until 5:00 PM" today. */
function statusUntil(expiration: number | undefined, now: Date): string | null {
  if (!expiration) return null;
  const date = new Date(expiration * 1000);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === now.toDateString()) return `Until ${time}`;
  const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
  const month = date.toLocaleDateString(undefined, { month: "long" });
  return `Until ${weekday}, ${month} ${ordinal(date.getDate())}, ${time}`;
}

/** A status that hasn't expired yet; Slack clears expired ones lazily. */
export function activeStatus(
  user: SlackUser | undefined,
  now: Date,
): { readonly emoji: string | null; readonly text: string; readonly until: string | null } | null {
  const profile = user?.profile;
  if (!profile || (!profile.status_emoji && !profile.status_text)) return null;
  if (profile.status_expiration && profile.status_expiration * 1000 <= now.getTime()) return null;
  return {
    emoji: profile.status_emoji ? profile.status_emoji.replace(/^:|:$/g, "") : null,
    text: profile.status_text ?? "",
    until: statusUntil(profile.status_expiration, now),
  };
}

/** "today at 3:04 PM", "yesterday at 9:12 AM", "3 days ago" or "on Nov 19", for thread summaries. */
export function lastReplyLabel(ts: string, now: Date): string {
  const date = tsToDate(ts);
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((today - day) / 86_400_000);
  if (days <= 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  if (days < 7) return `${days} days ago`;
  return `on ${date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  })}`;
}

/** The person's local time, e.g. "10:01 AM", from their Slack time zone. */
export function localTime(tz: string | undefined, now: Date): string | null {
  if (!tz) return null;
  try {
    return now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", timeZone: tz });
  } catch {
    return null;
  }
}

/** Slack's inline image bounds: wide images run to 540px, tall ones stop at 360px. */
export function imageBox(file: SlackFile, maxWidth = 540, maxHeight = 360) {
  const width = file.original_w ?? maxWidth;
  const height = file.original_h ?? maxHeight;
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Image files whose thumbnails Slack rendered; others keep the file card. */
export function isImageFile(file: SlackFile): boolean {
  return (
    file.mode !== "tombstone" &&
    file.mimetype?.startsWith("image/") === true &&
    (file.thumb_720 ?? file.thumb_480 ?? file.thumb_360) !== undefined
  );
}

export interface SlackPermalink {
  readonly channel: string;
  readonly ts: string | null;
  readonly threadTs: string | null;
}

/** A Slack conversation or message link (`https://team.slack.com/archives/C…/p1712345678123456`). */
export function parseSlackPermalink(url: string): SlackPermalink | null {
  const parsed = URL.parse(url);
  if (parsed === null || parsed.protocol !== "https:" || !/\.slack\.com$/.test(parsed.hostname)) {
    return null;
  }
  const match = /^\/archives\/([A-Z0-9]{2,32})(?:\/p(\d{10})(\d{6}))?\/?$/.exec(parsed.pathname);
  if (match === null) return null;
  const threadTs = parsed.searchParams.get("thread_ts");
  return {
    channel: match[1]!,
    ts: match[2] && match[3] ? `${match[2]}.${match[3]}` : null,
    threadTs: threadTs && /^\d{10}\.\d{6}$/.test(threadTs) ? threadTs : null,
  };
}

export interface ReactionGroup {
  /** The shortcode without a skin tone, which all variants share. */
  readonly base: string;
  /** The variants in Slack's order; the first one's glyph shows on the pill. */
  readonly variants: ReadonlyArray<SlackReaction>;
  readonly count: number;
  readonly users: ReadonlyArray<string>;
}

const emojiBase = (name: string) => name.split("::")[0] ?? name;

/** Slack shows skin-tone variants of one emoji as a single pill with their summed count. */
export function groupReactions(reactions: ReadonlyArray<SlackReaction>): ReactionGroup[] {
  const groups = new Map<string, SlackReaction[]>();
  for (const reaction of reactions) {
    const base = emojiBase(reaction.name);
    groups.set(base, [...(groups.get(base) ?? []), reaction]);
  }
  return [...groups].map(([base, variants]) => ({
    base,
    variants,
    count: variants.reduce((sum, variant) => sum + variant.count, 0),
    users: [...new Set(variants.flatMap((variant) => variant.users))],
  }));
}

/**
 * The reaction a click on a pill toggles: the variant I reacted with, else my own skin tone when
 * the emoji takes one (some variant has a tone), else the variant on the pill.
 */
export function reactionToToggle(group: ReactionGroup, me: string, skinTone: number): string {
  const mine = group.variants.find((variant) => variant.users.includes(me));
  if (mine !== undefined) return mine.name;
  const toned = group.variants.some((variant) => variant.name.includes("::skin-tone-"));
  if (toned) return skinTone > 1 ? `${group.base}::skin-tone-${skinTone}` : group.base;
  return group.variants[0]!.name;
}

/** "Ana", "Ana and Bo", "Ana, Bo and Cy", "Ana, Bo and 3 others". */
export function nameList(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const others = names.length - 2;
  return `${names.slice(0, 2).join(", ")} and ${others} others`;
}

/**
 * Slack's line for consecutive joins or leaves: "Jill and Chris joined #general.",
 * "Claude was added to #general by scot. Also, Lauren joined."
 */
export function membershipLine(
  messages: ReadonlyArray<SlackMessage>,
  name: (id: string | undefined) => string,
  where: string | undefined,
): string {
  const place = where ? ` #${where}` : "";
  if (messages.length > 0 && membershipKind(messages[0]!) === "leave") {
    const people = [...new Set(messages.map((message) => message.user))];
    return `${nameList(people.map(name))} left${place}.`;
  }
  // One clause per inviter, plus one for people who joined on their own, in order of appearance.
  const clauses = new Map<string, string[]>();
  const seen = new Set<string | undefined>();
  for (const message of messages) {
    if (seen.has(message.user)) continue;
    seen.add(message.user);
    const key = message.inviter ?? "";
    clauses.set(key, [...(clauses.get(key) ?? []), name(message.user)]);
  }
  return [...clauses]
    .map(([inviter, people], index) => {
      const who = nameList(people);
      const to = index === 0 ? (inviter ? ` to${place}` : place) : "";
      const sentence =
        inviter === ""
          ? `${who} joined${to}.`
          : `${who} ${people.length === 1 ? "was" : "were"} added${to} by ${name(inviter)}.`;
      return index === 0 ? sentence : `Also, ${sentence}`;
    })
    .join(" ");
}

/** "46m", "1h 5m", for how long a huddle ran. */
function huddleDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  if (minutes < 1) return "under a minute";
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes}m`;
  return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
}

/** Slack's huddle line: "A huddle happened. You and Sam were in the huddle for 46m." */
export function huddleLine(
  room: SlackHuddleRoom,
  name: (id: string) => string,
  me: string,
): string {
  if (room.has_ended !== true) return "A huddle is happening.";
  const people = room.participant_history ?? [];
  const names = [
    ...(people.includes(me) ? ["You"] : []),
    ...people.filter((id) => id !== me).map(name),
  ];
  const duration =
    room.date_start !== undefined && room.date_end !== undefined
      ? ` for ${huddleDuration(room.date_end - room.date_start)}`
      : "";
  if (names.length === 0) return "A huddle happened.";
  const were = names.length === 1 && names[0] !== "You" ? "was" : "were";
  return `A huddle happened. ${nameList(names)} ${were} in the huddle${duration}.`;
}
