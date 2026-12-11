import { formatBytes } from "@t3tools/shared/formatBytes";

import { escapeMrkdwn } from "./mrkdwn";
import type {
  SlackAttachment,
  SlackBlock,
  SlackBot,
  SlackConversation,
  SlackElement,
  SlackMessage,
  SlackTextObject,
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

const isSlackSystemUser = (id: string | undefined) =>
  id !== undefined && SLACK_SYSTEM_USERS.has(id);

/** A person's name for display, never their raw ID: unresolved users read "Unknown user". */
function userLabel(id: string | undefined, users: ReadonlyMap<string, SlackUser>): string {
  const system = id === undefined ? undefined : SLACK_SYSTEM_USERS.get(id);
  if (system !== undefined) return system;
  return userDisplayName(id === undefined ? undefined : users.get(id)) ?? "Unknown user";
}

/** Group DMs list their members by handle in their name: `mpdm-ana--bo--cy-1`. */
const mpimHandles = (conversation: SlackConversation) =>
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

/** Link previews Slack attached for URLs in the message; these aren't quoted as message body. */
const isLinkUnfurl = (attachment: SlackAttachment) =>
  attachment.from_url !== undefined || attachment.original_url !== undefined;

const textOf = (value: string | SlackTextObject | undefined): string =>
  typeof value === "string" ? value : (value?.text ?? "");

function inlineToMrkdwn(element: SlackElement): string {
  switch (element.type) {
    case "text":
      return escapeMrkdwn(textOf(element.text));
    case "link":
    case "attachment_mention":
      return element.url
        ? `<${element.url}${textOf(element.text) ? `|${escapeMrkdwn(textOf(element.text))}` : ""}>`
        : "";
    case "user":
      return `<@${element.user_id ?? ""}>`;
    case "channel":
      return `<#${element.channel_id ?? ""}>`;
    case "usergroup":
      return `<!subteam^${element.usergroup_id ?? ""}>`;
    case "broadcast":
      return `<!${element.range ?? "here"}>`;
    case "emoji":
      return element.name ? `:${element.name}:` : "";
    case "date":
      return (
        element.fallback ??
        (element.timestamp ? new Date(element.timestamp * 1000).toLocaleString() : "")
      );
    default:
      return escapeMrkdwn(textOf(element.text));
  }
}

const inlinesToMrkdwn = (elements: ReadonlyArray<SlackElement> | undefined) =>
  (elements ?? []).map(inlineToMrkdwn).join("");

function richTextToMrkdwn(elements: ReadonlyArray<SlackElement> | undefined): string {
  return (elements ?? [])
    .map((element) => {
      switch (element.type) {
        case "rich_text_section":
          return inlinesToMrkdwn(element.elements).replace(/^\n+|\n+$/g, "");
        case "rich_text_list":
          return (element.elements ?? [])
            .map((item, index) => {
              const marker =
                element.style === "ordered" ? `${(element.offset ?? 0) + index + 1}.` : "•";
              return `${"  ".repeat(element.indent ?? 0)}${marker} ${inlinesToMrkdwn(item.elements)}`;
            })
            .join("\n");
        case "rich_text_quote":
          return inlinesToMrkdwn(element.elements)
            .split("\n")
            .map((line) => `&gt; ${line}`)
            .join("\n");
        case "rich_text_preformatted":
          return `\`\`\`${(element.elements ?? []).map((run) => textOf(run.text) || run.url || "").join("")}\`\`\``;
        default:
          return "";
      }
    })
    .filter(Boolean)
    .join("\n");
}

function blocksToMrkdwn(blocks: ReadonlyArray<SlackBlock> | undefined): string[] {
  return (blocks ?? []).flatMap((block): string[] => {
    switch (block.type) {
      case "section":
        return [textOf(block.text), ...(block.fields ?? []).map((field) => field.text)].filter(
          Boolean,
        );
      case "header":
        return textOf(block.text) ? [`*${textOf(block.text)}*`] : [];
      case "context": {
        const text = (block.elements ?? [])
          .map((element) => textOf(element.text))
          .filter(Boolean)
          .join("  ");
        return text ? [text] : [];
      }
      case "rich_text": {
        const text = richTextToMrkdwn(block.elements);
        return text ? [text] : [];
      }
      case "markdown":
        return textOf(block.text) ? [textOf(block.text)] : [];
      case "table":
        return [
          (block.rows ?? [])
            .map((row) =>
              row
                .map((cell) =>
                  cell === null
                    ? ""
                    : cell.type === "rich_text"
                      ? richTextToMrkdwn(cell.elements)
                      : escapeMrkdwn(textOf(cell.text)),
                )
                .join(" | "),
            )
            .join("\n"),
        ];
      default:
        return [];
    }
  });
}

/**
 * A message's content as mrkdwn, for agent prompts. Bots often put the real content in blocks or
 * attachments and keep `text` as a notification fallback, so those win.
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
  return bytes === undefined ? undefined : formatBytes(bytes);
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
  // A person's message sent through an app still carries the app's bot_profile; Slack shows the
  // person, and only true bot messages as the app.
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
