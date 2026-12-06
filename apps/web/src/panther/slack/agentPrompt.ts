import { PANTHER_BRIEF_CONTEXT_MAX_LENGTH } from "@t3tools/contracts";
import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";

import type { BriefItem } from "../ai/briefStore";

import { mrkdwnToPlainText, parseMrkdwn, type MentionNames } from "./mrkdwn";
import type { SlackConversation, SlackMessage, SlackUser } from "./slackApi";
import { conversationName, messageBodies, tsToDate, type MessageAuthor } from "./slackLogic";

const MAX_CONTEXT_MESSAGES = 15;
const MAX_EARLIER_MESSAGES = 10;

/** How prompts name a conversation: "#general", or "a direct message with Ana". */
export function promptConversationLabel(
  conversation: SlackConversation,
  users: ReadonlyMap<string, SlackUser>,
  myUserId: string,
) {
  const name = conversationName(conversation, users, myUserId);
  return conversation.is_im || conversation.is_mpim ? `a direct message with ${name}` : `#${name}`;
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
  const text = messageBodies(message)
    .map((body) => mrkdwnToPlainText(parseMrkdwn(body), names))
    .join("\n");
  const files = (message.files ?? [])
    .map((file) => `[file: ${file.name ?? file.title ?? file.id}]`)
    .join(" ");
  return `${author(message).name} (${when}): ${[text, files].filter(Boolean).join(" ")}`;
}

/**
 * The prompt "Ask my agent" opens a new thread with: the message, then as much recent context as
 * fits the deep link's prompt limit, oldest dropped first.
 */
export function buildAgentPrompt(input: {
  readonly conversation: string;
  readonly message: SlackMessage;
  readonly context: ReadonlyArray<SlackMessage>;
  readonly permalink: string | null;
  readonly author: (message: SlackMessage) => MessageAuthor;
  readonly names: MentionNames;
}): string {
  const line = (message: SlackMessage) => messageLine(message, input.author, input.names);
  const head = [
    `Help me with this Slack message from ${input.conversation}.`,
    "",
    "Message:",
    line(input.message),
    ...(input.permalink ? ["", `Link: ${input.permalink}`] : []),
  ].join("\n");
  const context = input.context
    .filter((message) => message.ts !== input.message.ts)
    .slice(-MAX_CONTEXT_MESSAGES)
    .map(line);
  while (context.length > 0) {
    const prompt = `${head}\n\nRecent conversation, oldest first:\n${context.join("\n")}`;
    if (prompt.length <= PROMPT_LINK_MAX_PROMPT_LENGTH) return prompt;
    context.shift();
  }
  return head.slice(0, PROMPT_LINK_MAX_PROMPT_LENGTH);
}

/**
 * The "Catch me up" item: a few already-read messages for context, then the unread ones. The
 * oldest unread lines go first when the conversation is too long to send whole.
 */
export function catchUpBriefItem(input: {
  readonly conversationId: string;
  readonly conversation: string;
  readonly me: string;
  readonly earlier: ReadonlyArray<SlackMessage>;
  readonly unread: ReadonlyArray<SlackMessage>;
  readonly author: (message: SlackMessage) => MessageAuthor;
  readonly names: MentionNames;
}): BriefItem {
  const line = (message: SlackMessage) => messageLine(message, input.author, input.names);
  const head = `Conversation: ${input.conversation}. I am ${input.me}.`;
  const earlier = input.earlier.slice(-MAX_EARLIER_MESSAGES).map(line);
  const unread = input.unread.map(line);
  const assemble = () =>
    [
      head,
      ...(earlier.length > 0 ? [`Earlier messages I already read:\n${earlier.join("\n")}`] : []),
      `Unread messages, oldest first:\n${unread.join("\n")}`,
    ].join("\n\n");
  let context = assemble();
  while (context.length > PANTHER_BRIEF_CONTEXT_MAX_LENGTH && earlier.length > 0) {
    earlier.shift();
    context = assemble();
  }
  while (context.length > PANTHER_BRIEF_CONTEXT_MAX_LENGTH && unread.length > 1) {
    unread.shift();
    context = assemble();
  }
  return {
    id: `slack:${input.conversationId}`,
    version: `${input.unread[0]?.ts ?? ""}-${input.unread.at(-1)?.ts ?? ""}`,
    kind: "slack-catch-up",
    title: `Unread in ${input.conversation}`,
    context,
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
