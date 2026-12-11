import { PANTHER_BRIEF_CONTEXT_MAX_LENGTH } from "../ai/briefPrompt";
import type { BriefItem } from "../ai/briefStore";
import type { ItemRef } from "../links/itemRef";
import { workObject, type WorkObject, type WorkObjectEntry } from "../objects/workObject";

import { mrkdwnToPlainText, parseMrkdwn, type MentionNames } from "./mrkdwn";
import {
  fetchReplies,
  type SlackConversation,
  type SlackMessage,
  type SlackUser,
} from "./slackApi";
import { conversationName, messageBodies, tsToDate, type MessageAuthor } from "./slackLogic";

/** How prompts name a conversation: "#general", or "a direct message with Ana". */
export function promptConversationLabel(
  conversation: SlackConversation,
  users: ReadonlyMap<string, SlackUser>,
  myUserId: string,
) {
  const name = conversationName(conversation, users, myUserId);
  return conversation.is_im || conversation.is_mpim ? `a direct message with ${name}` : `#${name}`;
}

/** A message's text with names resolved and its files listed. */
function messageText(message: SlackMessage, names: MentionNames) {
  const text = messageBodies(message)
    .map((body) => mrkdwnToPlainText(parseMrkdwn(body), names))
    .join("\n");
  const files = (message.files ?? [])
    .map((file) => `[file: ${file.name ?? file.title ?? file.id}]`)
    .join(" ");
  return [text, files].filter(Boolean).join(" ");
}

function messageLine(
  message: SlackMessage,
  author: (message: SlackMessage) => MessageAuthor,
  names: MentionNames,
) {
  const when = tsToDate(message.ts).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `${author(message).name} (${when}): ${messageText(message, names)}`;
}

/** The "Ask my agent" item: just the message; the session reads it as an object with its thread. */
export function messageBriefItem(input: {
  readonly channel: string;
  readonly conversation: string;
  readonly message: SlackMessage;
  readonly permalink: string;
  readonly author: (message: SlackMessage) => MessageAuthor;
  readonly names: MentionNames;
}): BriefItem {
  return {
    id: `slack-message:${input.channel}:${input.message.ts}`,
    version: input.message.edited?.ts ?? input.message.ts,
    kind: "slack-catch-up",
    title: `Message in ${input.conversation}`,
    context: [
      `Slack message from ${input.conversation}:`,
      messageLine(input.message, input.author, input.names),
      `Link: ${input.permalink}`,
    ].join("\n"),
  };
}

/**
 * A Slack message as a session carries it: who wrote it, when, and the rest of its own thread.
 * The channel's other messages stay out; the agent can read more of Slack itself when it needs to.
 */
export async function slackMessageObject(input: {
  readonly channel: string;
  /** "#general", or "a direct message with Ana". */
  readonly conversation: string;
  readonly message: SlackMessage;
  readonly title: string;
  readonly ref: ItemRef | null;
  readonly permalink: string | null;
  readonly author: (message: SlackMessage) => MessageAuthor;
  readonly names: MentionNames;
}): Promise<WorkObject> {
  const { channel, message } = input;
  const threadTs = message.thread_ts ?? ((message.reply_count ?? 0) > 0 ? message.ts : undefined);
  const replies =
    threadTs === undefined ? [] : await fetchReplies(channel, threadTs).catch(() => []);
  const entry = (item: SlackMessage): WorkObjectEntry => {
    const author = input.author(item);
    return {
      author: author.name,
      ...(author.image ? { avatarUrl: author.image } : {}),
      at: tsToDate(item.ts).toISOString(),
      body: messageText(item, input.names),
    };
  };
  const main = entry(message);
  const thread = replies.filter((reply) => reply.ts !== message.ts).map(entry);
  return workObject({
    kind: "slack-message",
    title: input.title,
    ref: input.ref,
    body: main.body,
    details: {
      source: threadTs === undefined ? input.conversation : `Thread in ${input.conversation}`,
      author: main.author,
      avatarUrl: main.avatarUrl,
      at: main.at,
      link: input.permalink ?? undefined,
      ...(thread.length > 0 ? { thread } : {}),
    },
  });
}

/**
 * The "Summarize" item: every message in the chosen range, oldest first. When the range is too
 * long to send whole, the oldest lines go first.
 */
export function summaryBriefItem(input: {
  readonly conversationId: string;
  readonly conversation: string;
  readonly me: string;
  /** Such as "the last 7 days"; part of the item's title. */
  readonly range: string;
  readonly messages: ReadonlyArray<SlackMessage>;
  readonly author: (message: SlackMessage) => MessageAuthor;
  readonly names: MentionNames;
}): BriefItem {
  const line = (message: SlackMessage) => messageLine(message, input.author, input.names);
  const head = `Conversation: ${input.conversation}. I am ${input.me}. Messages from ${input.range}, oldest first:`;
  const lines = input.messages.map(line);
  let context = [head, ...lines].join("\n");
  while (context.length > PANTHER_BRIEF_CONTEXT_MAX_LENGTH && lines.length > 1) {
    lines.shift();
    context = [head, ...lines].join("\n");
  }
  return {
    id: `slack-summary:${input.conversationId}`,
    version: `${input.messages[0]?.ts ?? ""}-${input.messages.at(-1)?.ts ?? ""}`,
    kind: "slack-catch-up",
    title: `${input.conversation}, ${input.range}`,
    context,
  };
}
