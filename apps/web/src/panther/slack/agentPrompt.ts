import type { ItemRef } from "../links/itemRef";
import { workObject, type WorkObject, type WorkObjectEntry } from "../objects/workObject";

import {
  fetchReplies,
  type SlackConversation,
  type SlackMessage,
  type SlackUser,
} from "./slackApi";
import {
  conversationName,
  formatSlackText,
  messageBodies,
  tsToDate,
  type MentionNames,
  type MessageAuthor,
} from "./slackLogic";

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
    .map((body) => formatSlackText(body, names))
    .join("\n");
  const files = (message.files ?? [])
    .map((file) => `[file: ${file.name ?? file.title ?? file.id}]`)
    .join(" ");
  return [text, files].filter(Boolean).join(" ");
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
