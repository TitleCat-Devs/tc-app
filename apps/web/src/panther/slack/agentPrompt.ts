import { PANTHER_BRIEF_CONTEXT_MAX_LENGTH } from "../ai/briefPrompt";
import type { BriefItem } from "../ai/briefStore";

import { mrkdwnToPlainText, parseMrkdwn, type MentionNames } from "./mrkdwn";
import type { SlackConversation, SlackMessage, SlackUser } from "./slackApi";
import { conversationName, messageBodies, tsToDate, type MessageAuthor } from "./slackLogic";

const MAX_CONTEXT_MESSAGES = 15;

/** How prompts name a conversation: "#general", or "a direct message with Ana". */
export function promptConversationLabel(
  conversation: SlackConversation,
  users: ReadonlyMap<string, SlackUser>,
  myUserId: string,
) {
  const name = conversationName(conversation, users, myUserId);
  return conversation.is_im || conversation.is_mpim ? `a direct message with ${name}` : `#${name}`;
}

export function messageLine(
  message: SlackMessage,
  author: (message: SlackMessage) => MessageAuthor,
  names: MentionNames,
) {
  const when = tsToDate(message.ts).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const text = messageBodies(message)
    .map((body) => mrkdwnToPlainText(parseMrkdwn(body), names))
    .join("\n");
  const files = (message.files ?? [])
    .map((file) => `[file: ${file.name ?? file.title ?? file.id}]`)
    .join(" ");
  return `${author(message).name} (${when}): ${[text, files].filter(Boolean).join(" ")}`;
}

/**
 * The "Ask my agent" item: the message, then as much recent conversation before it as fits,
 * oldest dropped first.
 */
export function messageBriefItem(input: {
  readonly channel: string;
  readonly conversation: string;
  readonly message: SlackMessage;
  readonly context: ReadonlyArray<SlackMessage>;
  readonly permalink: string;
  readonly author: (message: SlackMessage) => MessageAuthor;
  readonly names: MentionNames;
}): BriefItem {
  const line = (message: SlackMessage) => messageLine(message, input.author, input.names);
  const head = [
    `Slack message from ${input.conversation}:`,
    line(input.message),
    `Link: ${input.permalink}`,
  ].join("\n");
  const context = input.context
    .filter((message) => message.ts !== input.message.ts)
    .slice(-MAX_CONTEXT_MESSAGES)
    .map(line);
  const text = () =>
    context.length === 0
      ? head
      : `${head}\n\nRecent conversation before it, oldest first:\n${context.join("\n")}`;
  while (context.length > 0 && text().length > PANTHER_BRIEF_CONTEXT_MAX_LENGTH) context.shift();
  return {
    id: `slack-message:${input.channel}:${input.message.ts}`,
    version: input.message.edited?.ts ?? input.message.ts,
    kind: "slack-catch-up",
    title: `Message in ${input.conversation}`,
    context: text(),
  };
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
