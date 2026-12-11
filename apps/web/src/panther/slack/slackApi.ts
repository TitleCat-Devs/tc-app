import * as Schema from "effect/Schema";

import { workspaceRequest } from "../titlecat/workspaceApi";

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

const SlackMessage = Schema.Struct({
  type: optionalString,
  subtype: optionalString,
  ts: Schema.String,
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
  thread_ts: optionalString,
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
  const items: A[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await load(cursor);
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

export async function fetchUser(user: string) {
  return (await slackGet("users.info", UserResponse, { user })).user;
}

const BotResponse = Schema.Struct({ bot: SlackBot });

export async function fetchBot(bot: string) {
  return (await slackGet("bots.info", BotResponse, { bot })).bot;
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

export async function fetchConversation(channel: string) {
  return (
    await slackGet("conversations.info", ChannelResponse, {
      channel,
    })
  ).channel;
}

const HistoryPage = Schema.Struct({
  ...pagedFields,
  messages: Schema.Array(SlackMessage),
  has_more: optionalBoolean,
});
export type HistoryPage = typeof HistoryPage.Type;

function fetchHistory(
  channel: string,
  options: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly oldest?: string;
    readonly latest?: string;
    readonly inclusive?: boolean;
  },
  signal?: AbortSignal,
) {
  return slackGet(
    "conversations.history",
    HistoryPage,
    {
      channel,
      limit: options.limit ?? 50,
      include_all_metadata: true,
      ...(options.cursor ? { cursor: options.cursor } : {}),
      ...(options.oldest ? { oldest: options.oldest } : {}),
      ...(options.latest ? { latest: options.latest } : {}),
      ...(options.inclusive ? { inclusive: true } : {}),
    },
    signal,
  );
}

export async function fetchLatestMessage(channel: string, signal?: AbortSignal) {
  const page = await fetchHistory(channel, { limit: 1 }, signal);
  return page.messages[0];
}

export async function fetchReplies(channel: string, ts: string, signal?: AbortSignal) {
  return collectPages(async (cursor) => {
    const page = await slackGet(
      "conversations.replies",
      HistoryPage,
      {
        channel,
        ts,
        limit: 200,
        include_all_metadata: true,
        ...(cursor ? { cursor } : {}),
      },
      signal,
    );
    return { ...page, items: page.messages };
  }, 10);
}

/** Fetches a single message by ID, handling both top-level channel messages and thread replies. */
export async function fetchMessage(
  channel: string,
  ts: string,
  threadTs?: string | null,
): Promise<SlackMessage | null> {
  if (threadTs && threadTs !== ts) {
    const replies = await fetchReplies(channel, threadTs).catch(() => []);
    const reply = replies.find((item) => item.ts === ts);
    if (reply !== undefined) return reply;
  }
  const page = await fetchHistory(channel, {
    oldest: ts,
    latest: ts,
    inclusive: true,
    limit: 1,
  }).catch(() => null);
  const exact = page?.messages.find((item) => item.ts === ts) ?? page?.messages[0];
  if (exact !== undefined) return exact;
  const replies = await fetchReplies(channel, threadTs || ts).catch(() => []);
  return replies.find((item) => item.ts === ts) ?? replies[0] ?? null;
}

const PermalinkResponse = Schema.Struct({ permalink: Schema.String });

export async function fetchPermalink(channel: string, ts: string) {
  return (
    await slackGet("chat.getPermalink", PermalinkResponse, {
      channel,
      message_ts: ts,
    })
  ).permalink;
}
