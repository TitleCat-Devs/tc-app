import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { workspaceRequest } from "../titlecat/workspaceApi";
import { slackMessageId } from "./slackLogic";

// Read methods go as GET query strings because Slack ignores JSON bodies on them.

const optionalString = Schema.optionalKey(Schema.String);
const optionalNumber = Schema.optionalKey(Schema.Number);
const optionalBoolean = Schema.optionalKey(Schema.Boolean);
const optionalStrings = Schema.optionalKey(Schema.Array(Schema.String));

export interface SlackTextObject {
  readonly type: "mrkdwn" | "plain_text";
  readonly text: string;
}

export interface SlackElement {
  readonly type: string;
  readonly text?: string | SlackTextObject;
  readonly style?:
    | {
        readonly bold?: boolean;
        readonly italic?: boolean;
        readonly strike?: boolean;
        readonly code?: boolean;
      }
    | string;
  readonly url?: string;
  readonly elements?: ReadonlyArray<SlackElement>;
  readonly indent?: number;
  readonly offset?: number;
  readonly user_id?: string;
  readonly channel_id?: string;
  readonly usergroup_id?: string;
  readonly range?: string;
  readonly name?: string;
  readonly timestamp?: number;
  readonly fallback?: string;
}

export interface SlackBlock {
  readonly type: string;
  readonly text?: SlackTextObject | string;
  readonly fields?: ReadonlyArray<SlackTextObject>;
  readonly elements?: ReadonlyArray<SlackElement>;
  readonly rows?: ReadonlyArray<ReadonlyArray<SlackBlock | null>>;
}

const SlackBlockSchema = Schema.declare(
  (input: unknown): input is SlackBlock =>
    typeof input === "object" &&
    input !== null &&
    "type" in input &&
    typeof input.type === "string",
);
const optionalBlocks = Schema.optionalKey(Schema.Array(SlackBlockSchema));

const SlackIdentity = Schema.Struct({
  user_id: Schema.String,
  user: Schema.String,
  team_id: Schema.String,
  team: Schema.String,
  url: Schema.String,
});
export type SlackIdentity = typeof SlackIdentity.Type;

const SlackProfile = Schema.Struct({
  display_name: optionalString,
  real_name: optionalString,
  email: optionalString,
  is_custom_image: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  image_48: optionalString,
  image_72: optionalString,
});
export type SlackProfile = typeof SlackProfile.Type;

const SlackUser = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  deleted: optionalBoolean,
  is_bot: optionalBoolean,
  is_app_user: optionalBoolean,
  real_name: optionalString,
  profile: Schema.optionalKey(SlackProfile),
});
export type SlackUser = typeof SlackUser.Type;

const SlackBot = Schema.Struct({
  id: Schema.String,
  name: optionalString,
  app_id: optionalString,
  user_id: optionalString,
  icons: Schema.optionalKey(
    Schema.Struct({ image_36: optionalString, image_48: optionalString, image_72: optionalString }),
  ),
});
export type SlackBot = typeof SlackBot.Type;

const SlackConversation = Schema.Struct({
  id: Schema.String,
  name: optionalString,
  is_channel: optionalBoolean,
  is_group: optionalBoolean,
  is_im: optionalBoolean,
  is_mpim: optionalBoolean,
  is_private: optionalBoolean,
  is_archived: optionalBoolean,
  user: optionalString,
  /** From conversations.info: where Slack's own apps have read up to; zero when never read. */
  last_read: optionalString,
});
export type SlackConversation = typeof SlackConversation.Type;

const SlackFile = Schema.Struct({
  id: Schema.String,
  name: optionalString,
  title: optionalString,
  mimetype: optionalString,
  size: optionalNumber,
  permalink: optionalString,
});
export type SlackFile = typeof SlackFile.Type;

const SlackAttachment = Schema.Struct({
  fallback: optionalString,
  from_url: optionalString,
  original_url: optionalString,
  pretext: optionalString,
  title: optionalString,
  title_link: optionalString,
  text: optionalString,
  author_name: optionalString,
  footer: optionalString,
  fields: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ title: optionalString, value: optionalString, short: optionalBoolean }),
    ),
  ),
  blocks: optionalBlocks,
});
export type SlackAttachment = typeof SlackAttachment.Type;

const messageIdentity = {
  type: optionalString,
  subtype: optionalString,
  hidden: optionalBoolean,
  deleted_ts: optionalString,
  channel: optionalString,
  ts: Schema.String,
  thread_ts: optionalString,
};

const SlackMessage = Schema.Struct({
  ...messageIdentity,
  user: optionalString,
  bot_id: optionalString,
  app_id: optionalString,
  username: optionalString,
  bot_profile: Schema.optionalKey(
    Schema.Struct({
      name: optionalString,
      app_id: optionalString,
      user_id: optionalString,
      icons: Schema.optionalKey(
        Schema.Struct({ image_48: optionalString, image_72: optionalString }),
      ),
    }),
  ),
  icons: Schema.optionalKey(Schema.Struct({ image_48: optionalString })),
  text: optionalString,
  reply_count: optionalNumber,
  reply_users: optionalStrings,
  edited: Schema.optionalKey(Schema.Struct({ user: Schema.String, ts: Schema.String })),
  files: Schema.optionalKey(Schema.Array(SlackFile)),
  blocks: optionalBlocks,
  attachments: Schema.optionalKey(Schema.Array(SlackAttachment)),
});
export type SlackMessage = typeof SlackMessage.Type;

const pagedFields = {
  response_metadata: Schema.optionalKey(Schema.Struct({ next_cursor: optionalString })),
};

interface Paged {
  readonly response_metadata?: { readonly next_cursor?: string };
}

const nextCursor = (page: Paged) => page.response_metadata?.next_cursor || undefined;

function slackGet<A>(
  path: string,
  schema: Schema.Codec<A>,
  query: Record<string, string | number | boolean>,
  signal?: AbortSignal,
) {
  return workspaceRequest(
    { service: "slack", path, method: "GET", query, ...(signal ? { signal } : {}) },
    schema,
  );
}

const ChannelResponse = Schema.Struct({ channel: SlackConversation });

export function fetchIdentity(signal?: AbortSignal) {
  return slackGet("auth.test", SlackIdentity, {}, signal);
}

async function collectPages<A>(
  load: (cursor: string | undefined) => Promise<Paged & { readonly items: ReadonlyArray<A> }>,
  maxPages: number,
): Promise<A[]> {
  const epoch = titlecatSessionEpoch();
  const items: A[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await load(cursor);
    if (epoch !== titlecatSessionEpoch()) throw new DOMException("Account changed", "AbortError");
    items.push(...result.items);
    cursor = nextCursor(result);
    if (cursor === undefined) break;
  }
  return items;
}

const UsersPage = Schema.Struct({ ...pagedFields, members: Schema.Array(SlackUser) });

export function fetchUsers(signal?: AbortSignal) {
  return collectPages(async (cursor) => {
    const page = await slackGet(
      "users.list",
      UsersPage,
      { limit: 200, ...(cursor ? { cursor } : {}) },
      signal,
    );
    return { ...page, items: page.members };
  }, 25);
}

const UserResponse = Schema.Struct({ user: SlackUser });

export async function fetchUser(user: string, signal?: AbortSignal) {
  return (await slackGet("users.info", UserResponse, { user }, signal)).user;
}

const BotResponse = Schema.Struct({ bot: SlackBot });

export async function fetchBot(bot: string, signal?: AbortSignal) {
  return (await slackGet("bots.info", BotResponse, { bot }, signal)).bot;
}

const ConversationsPage = Schema.Struct({
  ...pagedFields,
  channels: Schema.Array(SlackConversation),
});

export function fetchMyConversations(signal?: AbortSignal) {
  return collectPages(async (cursor) => {
    const page = await slackGet(
      "users.conversations",
      ConversationsPage,
      {
        types: "public_channel,private_channel,mpim,im",
        exclude_archived: true,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      },
      signal,
    );
    return { ...page, items: page.channels };
  }, 10);
}

export async function fetchConversation(channel: string, signal?: AbortSignal) {
  return (await slackGet("conversations.info", ChannelResponse, { channel }, signal)).channel;
}

function visibleMessage(channel: string, row: SlackMessage) {
  return (
    (row.channel === undefined || row.channel === channel) &&
    (row.type === undefined || row.type === "message") &&
    !row.hidden &&
    !row.deleted_ts &&
    row.subtype !== "message_deleted" &&
    row.subtype !== "tombstone"
  );
}

const MessageResponse = Schema.Struct({
  ok: Schema.Boolean,
  type: Schema.String,
  channel: Schema.String,
  message: Schema.Struct(messageIdentity),
});

/** reactions.get reads one exact message, including a reply, without paging through its thread. */
export async function fetchMessageIdentity(channel: string, ts: string, signal: AbortSignal) {
  const result = await slackGet(
    "reactions.get",
    MessageResponse,
    { channel, timestamp: ts },
    signal,
  );
  signal.throwIfAborted();
  const { message } = result;
  return result.ok &&
    result.type === "message" &&
    result.channel === channel &&
    message.type === "message" &&
    message.ts === ts &&
    visibleMessage(channel, message)
    ? message
    : null;
}

const RepliesPage = Schema.Struct({
  ...pagedFields,
  messages: Schema.Array(SlackMessage),
  has_more: optionalBoolean,
});

export interface SlackMessageThread {
  readonly message: SlackMessage;
  readonly messages: ReadonlyArray<SlackMessage>;
}

export const MISSING_SLACK_MESSAGE =
  "That message is no longer available. Open the conversation in Slack and choose a message you can still see.";
const INCOMPLETE_THREAD =
  "Slack didn’t return the whole thread. Refresh Slack and try adding the message again.";
export const THREAD_TOO_LARGE =
  "This Slack thread exceeds the file size limit. Choose a smaller thread.";

/** Slack accepts a parent, a reply or an unthreaded timestamp at conversations.replies. */
export async function fetchMessageThread(
  channel: string,
  ts: string,
  threadTs: string | null,
  signal: AbortSignal,
): Promise<SlackMessageThread> {
  const rows = new Map<string, SlackMessage>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  let bytes = 0;
  do {
    signal.throwIfAborted();
    const page = await slackGet(
      "conversations.replies",
      RepliesPage,
      {
        channel,
        ts: threadTs ?? ts,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      },
      signal,
    );
    signal.throwIfAborted();
    bytes += new Blob([JSON.stringify(page.messages)]).size;
    if (bytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES) throw new Error(THREAD_TOO_LARGE);
    for (const row of page.messages) {
      if (!visibleMessage(channel, row)) {
        rows.delete(row.ts);
      } else {
        rows.set(row.ts, row);
      }
    }
    cursor = nextCursor(page);
    if ((page.has_more && !cursor) || (cursor && cursors.has(cursor))) {
      throw new Error(INCOMPLETE_THREAD);
    }
    if (cursor) cursors.add(cursor);
  } while (cursor);

  const message = rows.get(ts);
  if (!message) throw new Error(MISSING_SLACK_MESSAGE);
  const rootTs = message.thread_ts ?? ts;
  const root = rows.get(rootTs);
  const messages = [...rows.values()].toSorted((a, b) => Number(a.ts) - Number(b.ts));
  if (
    !root ||
    !slackMessageId(channel, rootTs) ||
    (threadTs !== null && threadTs !== rootTs) ||
    messages[0] !== root ||
    (root.reply_count ?? 0) > messages.length - 1 ||
    messages.some((row) => row.thread_ts !== undefined && row.thread_ts !== rootTs)
  ) {
    throw new Error(INCOMPLETE_THREAD);
  }
  return { message, messages };
}

const PermalinkResponse = Schema.Struct({ permalink: Schema.String });

export async function fetchPermalink(channel: string, ts: string, signal?: AbortSignal) {
  return (
    await slackGet(
      "chat.getPermalink",
      PermalinkResponse,
      {
        channel,
        message_ts: ts,
      },
      signal,
    )
  ).permalink;
}
