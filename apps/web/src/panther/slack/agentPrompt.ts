import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";

import { presentRefs, slackMessageRef } from "../links/itemRef";
import { workObject } from "../objects/workObject";
import {
  fetchMessageThread,
  fetchPermalink,
  MISSING_SLACK_MESSAGE,
  THREAD_TOO_LARGE,
  type SlackConversation,
  type SlackMessage,
  type SlackUser,
} from "./slackApi";
import {
  conversationName,
  conversationTitle,
  formatSlackText,
  messageAuthor,
  messageBodies,
  tsToDate,
  tsToParam,
  userDisplayName,
  type MentionNames,
} from "./slackLogic";
import {
  ensureBots,
  ensureConversation,
  ensureUsers,
  isPublicSlackChannel,
  needsSlackConnection,
  requireSlackDirectory,
} from "./slackStore";

function promptConversationLabel(
  conversation: SlackConversation,
  users: ReadonlyMap<string, SlackUser>,
  myUserId: string,
) {
  const name = conversationName(conversation, users, myUserId);
  return conversation.is_im || conversation.is_mpim ? `a direct message with ${name}` : `#${name}`;
}

function messageText(message: SlackMessage, names: MentionNames) {
  const text = messageBodies(message)
    .map((body) => formatSlackText(body, names))
    .join("\n");
  const files = (message.files ?? [])
    .map((file) => `[File: ${file.name ?? file.title ?? file.id}]`)
    .join(" ");
  return [text, files].filter(Boolean).join(" ") || "[No message text]";
}

export const replyCountLabel = (count: number) => (count === 1 ? "1 reply" : `${count} replies`);

export function slackAttachmentError(error: unknown) {
  if (
    error instanceof Error &&
    /^Slack request failed: (thread_not_found|message_not_found|channel_not_found)$/.test(
      error.message,
    )
  )
    return MISSING_SLACK_MESSAGE;
  if (needsSlackConnection(error)) return "Connect Slack to add this conversation.";
  return error instanceof Error ? error.message : "Couldn’t load this conversation. Try again.";
}

/** Keep the selected message's identity even when it is a reply in the middle of a long thread. */
export async function resolveSlackMessagePayload(input: {
  readonly channel: string;
  readonly ts: string;
  readonly threadTs: string | null;
  readonly teamId: string | null;
  readonly signal: AbortSignal;
}) {
  const { channel, ts, threadTs, teamId, signal } = input;
  const { identity } = await requireSlackDirectory(signal);
  signal.throwIfAborted();
  if (teamId && teamId !== identity.team_id) {
    throw new Error(`Open ${identity.team} in Slack, or connect the workspace you’re viewing.`);
  }
  const [thread, fetchedLink] = await Promise.all([
    fetchMessageThread(channel, ts, threadTs, signal),
    fetchPermalink(channel, ts, signal).catch((error: unknown) => {
      if (needsSlackConnection(error)) throw error;
      return null;
    }),
    ensureConversation(channel),
  ]);
  signal.throwIfAborted();
  const { message, messages } = thread;
  await Promise.all([ensureUsers(messages.map((row) => row.user)), ensureBots(messages)]);
  signal.throwIfAborted();
  const directory = await requireSlackDirectory(signal);
  signal.throwIfAborted();
  const { users, bots, conversationsById } = directory;
  if (
    identity.team_id !== directory.identity.team_id ||
    identity.user_id !== directory.identity.user_id
  )
    throw new DOMException("Account changed", "AbortError");
  const staffWide = isPublicSlackChannel(directory, teamId, channel);
  const names: MentionNames = {
    user: (id) => userDisplayName(users.get(id)),
    channel: (id) => conversationsById.get(id)?.name,
  };
  const author = messageAuthor(message, users, bots);
  const conversation = conversationsById.get(channel);
  const label = conversation
    ? promptConversationLabel(conversation, users, identity.user_id)
    : "Slack";
  const channelTitle = conversation
    ? conversationTitle(conversation, users, identity.user_id)
    : "Slack";
  const selectedText = messageText(message, names);
  const summary = selectedText.replace(/\s+/g, " ").trim().slice(0, 72);
  const title = `${author.name} in ${channelTitle} · ${summary}`;
  const selectedRef = slackMessageRef(channel, ts, title);
  const ref = staffWide && selectedRef ? { ...selectedRef, staffWide: true } : selectedRef;
  const count = messages.length - 1;
  const position = messages.indexOf(message);
  const source =
    position > 0
      ? `Reply ${position} of ${count} in ${label}`
      : count > 0
        ? `Thread in ${label} · ${replyCountLabel(count)}`
        : label;
  const body =
    count === 0
      ? selectedText
      : messages
          .map((row, index) => {
            const by = messageAuthor(row, users, bots).name;
            const marker = index === 0 ? "Original message" : `Reply ${index}`;
            const selected = row.ts === ts ? " (selected)" : "";
            return `${marker}${selected} · ${by} · ${tsToDate(row.ts).toISOString()}\n${messageText(row, names)}`;
          })
          .join("\n\n");
  if (new Blob([body]).size > PROVIDER_SEND_TURN_MAX_FILE_BYTES) throw new Error(THREAD_TOO_LARGE);
  const root = messages[0]!;
  const rootRef =
    staffWide && position > 0
      ? slackMessageRef(channel, root.ts, `Thread in ${channelTitle}`)
      : null;
  const suffix =
    root.ts === ts ? "" : `?${new URLSearchParams({ thread_ts: root.ts, cid: channel })}`;
  const object = workObject({
    kind: "slack-message",
    title: ref?.title ?? title,
    ref,
    body,
    details: {
      ...(staffWide ? { staffWide: true } : {}),
      complete: true,
      source,
      author: author.name,
      avatarUrl: author.image,
      at: tsToDate(ts).toISOString(),
      link:
        fetchedLink ??
        `${identity.url.replace(/\/$/, "")}/archives/${channel}/${tsToParam(ts)}${suffix}`,
    },
  });
  const links = presentRefs([ref, rootRef && { ...rootRef, staffWide: true }]);
  return { ref, links, object, replyCount: count };
}
