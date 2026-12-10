import * as Schema from "effect/Schema";

import { titlecatErrorCode, uploadToTitlecat } from "../titlecat/titlecatAdmin";
import { workspaceRequest } from "../titlecat/workspaceApi";
import type { SlackBlock } from "./blockKit";

export type { SlackBlock } from "./blockKit";
import type { RichTextBlock } from "./slackRichTextCompose";

// Read methods go as GET query strings because Slack ignores JSON bodies on them; write methods
// that document JSON support go as POST bodies.

const optionalString = Schema.optionalKey(Schema.String);
const optionalNumber = Schema.optionalKey(Schema.Number);
const optionalBoolean = Schema.optionalKey(Schema.Boolean);
const optionalStrings = Schema.optionalKey(Schema.Array(Schema.String));

// The Block Kit renderer reads blocks defensively, so only their `type` is checked here.
const SlackBlock = Schema.declare(
  (input: unknown): input is SlackBlock =>
    typeof input === "object" &&
    input !== null &&
    "type" in input &&
    typeof input.type === "string",
);
const optionalBlocks = Schema.optionalKey(Schema.Array(SlackBlock));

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
  title: optionalString,
  pronouns: optionalString,
  email: optionalString,
  phone: optionalString,
  is_custom_image: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  image_48: optionalString,
  image_72: optionalString,
  image_192: optionalString,
  image_512: optionalString,
  status_emoji: optionalString,
  status_text: optionalString,
  /** Unix seconds when the status clears; 0 when it doesn't. */
  status_expiration: optionalNumber,
  bot_id: optionalString,
  api_app_id: optionalString,
});
export type SlackProfile = typeof SlackProfile.Type;

const SlackUser = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  deleted: optionalBoolean,
  is_bot: optionalBoolean,
  is_app_user: optionalBoolean,
  is_admin: optionalBoolean,
  is_owner: optionalBoolean,
  is_primary_owner: optionalBoolean,
  real_name: optionalString,
  tz: optionalString,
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
  topic: Schema.optionalKey(Schema.Struct({ value: Schema.String })),
  purpose: Schema.optionalKey(Schema.Struct({ value: Schema.String })),
  num_members: optionalNumber,
  /** Unix seconds. */
  created: optionalNumber,
  creator: optionalString,
  /** From conversations.info: where Slack's own apps have read up to; zero when never read. */
  last_read: optionalString,
});
export type SlackConversation = typeof SlackConversation.Type;

const SlackReaction = Schema.Struct({
  name: Schema.String,
  count: Schema.Number,
  users: Schema.Array(Schema.String),
});
export type SlackReaction = typeof SlackReaction.Type;

const SlackFile = Schema.Struct({
  id: Schema.String,
  name: optionalString,
  title: optionalString,
  mimetype: optionalString,
  filetype: optionalString,
  pretty_type: optionalString,
  size: optionalNumber,
  permalink: optionalString,
  mode: optionalString,
  user: optionalString,
  /** Unix seconds. */
  created: optionalNumber,
  url_private: optionalString,
  url_private_download: optionalString,
  original_w: optionalNumber,
  original_h: optionalNumber,
  thumb_360: optionalString,
  thumb_480: optionalString,
  thumb_720: optionalString,
  thumb_1024: optionalString,
  /** A first-page image for PDFs and documents Slack can render. */
  thumb_pdf: optionalString,
  thumb_video: optionalString,
  thumb_video_w: optionalNumber,
  thumb_video_h: optionalNumber,
  duration_ms: optionalNumber,
});
export type SlackFile = typeof SlackFile.Type;

const SlackAttachment = Schema.Struct({
  fallback: optionalString,
  color: optionalString,
  service_name: optionalString,
  service_icon: optionalString,
  from_url: optionalString,
  original_url: optionalString,
  image_url: optionalString,
  thumb_url: optionalString,
  is_msg_unfurl: optionalBoolean,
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
  author_icon: optionalString,
  author_link: optionalString,
  footer_icon: optionalString,
  blocks: optionalBlocks,
  is_app_unfurl: optionalBoolean,
  app_unfurl_url: optionalString,
  bot_id: optionalString,
  app_id: optionalString,
});
export type SlackAttachment = typeof SlackAttachment.Type;

const SlackHuddleRoom = Schema.Struct({
  id: Schema.String,
  /** Unix seconds. */
  date_start: optionalNumber,
  date_end: optionalNumber,
  has_ended: optionalBoolean,
  /** Who is in the huddle now. */
  participants: optionalStrings,
  /** Everyone who was in it. */
  participant_history: optionalStrings,
  huddle_link: optionalString,
});
export type SlackHuddleRoom = typeof SlackHuddleRoom.Type;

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
  latest_reply: optionalString,
  edited: Schema.optionalKey(Schema.Struct({ user: Schema.String, ts: Schema.String })),
  reactions: Schema.optionalKey(Schema.Array(SlackReaction)),
  files: Schema.optionalKey(Schema.Array(SlackFile)),
  blocks: optionalBlocks,
  attachments: Schema.optionalKey(Schema.Array(SlackAttachment)),
  /** Who added the person, on `channel_join` and `group_join`. */
  inviter: optionalString,
  /** The new values on `channel_topic`, `channel_purpose` and `channel_name`. */
  topic: optionalString,
  purpose: optionalString,
  name: optionalString,
  old_name: optionalString,
  /** The call on a `huddle_thread` message. */
  room: Schema.optionalKey(SlackHuddleRoom),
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

function slackPost(path: string, body: Record<string, unknown>): Promise<unknown>;
function slackPost<A>(
  path: string,
  body: Record<string, unknown>,
  schema: Schema.Codec<A>,
): Promise<A>;
function slackPost<A>(path: string, body: Record<string, unknown>, schema?: Schema.Codec<A>) {
  const request = { service: "slack", path, method: "POST", body } as const;
  return schema === undefined ? workspaceRequest(request) : workspaceRequest(request, schema);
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
      include_num_members: true,
    })
  ).channel;
}

const HistoryPage = Schema.Struct({
  ...pagedFields,
  messages: Schema.Array(SlackMessage),
  has_more: optionalBoolean,
});
export type HistoryPage = typeof HistoryPage.Type;

export function fetchHistory(
  channel: string,
  /**
   * With `latest`, the page just before it; with `oldest` alone, Slack returns the page just after
   * it (still newest first) and `has_more` means newer messages follow.
   */
  options: {
    readonly cursor?: string;
    readonly limit?: number;
    readonly oldest?: string;
    readonly latest?: string;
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
    },
    signal,
  );
}

export async function fetchReplies(channel: string, ts: string, signal?: AbortSignal) {
  const messages = await collectPages(async (cursor) => {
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
  return messages;
}

const SearchMatch = Schema.Struct({
  ts: Schema.String,
  text: optionalString,
  user: optionalString,
  username: optionalString,
  permalink: optionalString,
  channel: Schema.optionalKey(
    Schema.Struct({
      id: Schema.String,
      name: optionalString,
      is_im: optionalBoolean,
      is_mpim: optionalBoolean,
      is_private: optionalBoolean,
    }),
  ),
  blocks: optionalBlocks,
  attachments: Schema.optionalKey(Schema.Array(SlackAttachment)),
  files: Schema.optionalKey(Schema.Array(SlackFile)),
});
export type SearchMatch = typeof SearchMatch.Type;

const SearchResult = Schema.Struct({
  messages: Schema.Struct({
    matches: Schema.Array(SearchMatch),
    paging: Schema.optionalKey(Schema.Struct({ pages: optionalNumber, page: optionalNumber })),
    total: optionalNumber,
  }),
});

/** Slack's "Most relevant" or "Most recent". */
export type SearchSort = "score" | "timestamp";

export async function searchMessages(
  query: string,
  options: {
    readonly count?: number;
    readonly page?: number;
    readonly sort?: SearchSort;
  } = {},
  signal?: AbortSignal,
) {
  const result = await slackGet(
    "search.messages",
    SearchResult,
    {
      query,
      sort: options.sort ?? "timestamp",
      sort_dir: "desc",
      count: options.count ?? 40,
      page: options.page ?? 1,
    },
    signal,
  );
  return result.messages;
}

const PostMessageResponse = Schema.Struct({ message: SlackMessage, ts: Schema.String });

export async function postMessage(input: {
  readonly channel: string;
  readonly text: string;
  readonly blocks?: ReadonlyArray<RichTextBlock>;
  readonly threadTs?: string;
  readonly broadcast?: boolean;
}) {
  const result = await slackPost(
    "chat.postMessage",
    {
      channel: input.channel,
      text: input.text,
      ...(input.blocks ? { blocks: input.blocks } : {}),
      ...(input.threadTs
        ? { thread_ts: input.threadTs, reply_broadcast: input.broadcast === true }
        : {}),
    },
    PostMessageResponse,
  );
  return result.message;
}

export function updateMessage(channel: string, ts: string, text: string) {
  return slackPost("chat.update", { channel, ts, text });
}

export function deleteMessage(channel: string, ts: string) {
  return slackPost("chat.delete", { channel, ts });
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

export function setReaction(channel: string, ts: string, name: string, on: boolean) {
  return slackPost(on ? "reactions.add" : "reactions.remove", {
    channel,
    timestamp: ts,
    name,
  });
}

/** Largest upload TitleCat relays to Slack. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const UploadUrlResponse = Schema.Struct({ upload_url: Schema.String, file_id: Schema.String });

/**
 * Uploads a file's bytes to Slack without sharing it, returning its file ID for shareUploads.
 * Slack's upload host sends no CORS headers, so the bytes go through TitleCat's relay, which lets
 * the browser see progress and failures.
 */
export async function uploadToSlack(
  file: File,
  options: {
    readonly snippetType?: string;
    readonly onProgress?: (fraction: number) => void;
    readonly signal?: AbortSignal;
  } = {},
): Promise<string> {
  const reserved = await slackGet(
    "files.getUploadURLExternal",
    UploadUrlResponse,
    {
      filename: file.name,
      length: file.size,
      ...(options.snippetType ? { snippet_type: options.snippetType } : {}),
    },
    options.signal,
  );
  await uploadToTitlecat("/api/slack/upload", {
    query: { upload_url: reserved.upload_url },
    body: file,
    ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return reserved.file_id;
}

/** Shares uploaded files in a conversation as one message, with the composer's text as blocks. */
export function shareUploads(input: {
  readonly files: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly channel: string;
  readonly threadTs?: string;
  readonly blocks?: ReadonlyArray<RichTextBlock>;
  readonly comment?: string;
}) {
  // Slack ignores blocks when initial_comment is set, so a plain comment goes only without blocks.
  const message = input.blocks
    ? { blocks: input.blocks }
    : input.comment
      ? { initial_comment: input.comment }
      : {};
  return slackPost("files.completeUploadExternal", {
    files: input.files,
    channel_id: input.channel,
    ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
    ...message,
  });
}

export async function uploadFile(input: {
  readonly file: File;
  readonly channel: string;
  readonly threadTs?: string;
  readonly comment?: string;
}) {
  const id = await uploadToSlack(input.file);
  await shareUploads({
    files: [{ id, title: input.file.name }],
    channel: input.channel,
    ...(input.threadTs ? { threadTs: input.threadTs } : {}),
    ...(input.comment ? { comment: input.comment } : {}),
  });
}

const SlackUserGroup = Schema.Struct({
  id: Schema.String,
  handle: Schema.String,
  name: Schema.String,
  date_delete: optionalNumber,
  /** Member IDs, so Activity can tell which groups' mentions are yours. */
  users: optionalStrings,
});
export type SlackUserGroup = typeof SlackUserGroup.Type;

const UserGroupsResponse = Schema.Struct({ usergroups: Schema.Array(SlackUserGroup) });

export async function fetchUserGroups(signal?: AbortSignal) {
  const result = await slackGet(
    "usergroups.list",
    UserGroupsResponse,
    { include_users: true },
    signal,
  );
  return result.usergroups.filter((group) => !group.date_delete);
}

/** Messages in `[oldest, latest]`, newest first, up to `maxPages` pages of 200. */
export function fetchHistoryRange(
  channel: string,
  range: { readonly oldest: string; readonly latest?: string },
  maxPages = 5,
) {
  return collectPages(async (cursor) => {
    const page = await slackGet("conversations.history", HistoryPage, {
      channel,
      oldest: range.oldest,
      ...(range.latest ? { latest: range.latest } : {}),
      inclusive: true,
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    return { ...page, items: page.messages };
  }, maxPages);
}

export async function fetchLatestMessage(channel: string, signal?: AbortSignal) {
  const page = await fetchHistory(channel, { limit: 1 }, signal);
  return page.messages[0];
}

/** Moves Slack's own read cursor, so Slack's apps see the conversation as read too. */
export function markConversation(channel: string, ts: string) {
  return slackPost("conversations.mark", { channel, ts });
}

export async function joinConversation(channel: string) {
  return (await slackPost("conversations.join", { channel }, ChannelResponse)).channel;
}

export function leaveConversation(channel: string) {
  return slackPost("conversations.leave", { channel });
}

export function closeConversation(channel: string) {
  return slackPost("conversations.close", { channel });
}

export async function createConversation(name: string, isPrivate: boolean) {
  return (await slackPost("conversations.create", { name, is_private: isPrivate }, ChannelResponse))
    .channel;
}

const SlackPresence = Schema.Literals(["active", "away"]);
export type SlackPresence = typeof SlackPresence.Type;

const PresenceResponse = Schema.Struct({ presence: SlackPresence });

export async function fetchPresence(user: string, signal?: AbortSignal) {
  return (await slackGet("users.getPresence", PresenceResponse, { user }, signal)).presence;
}

const ScheduledMessage = Schema.Struct({
  id: Schema.String,
  channel_id: Schema.String,
  /** Epoch seconds. */
  post_at: Schema.Number,
  date_created: Schema.Number,
  text: optionalString,
});
export type ScheduledMessage = typeof ScheduledMessage.Type;

const ScheduledMessagesPage = Schema.Struct({
  ...pagedFields,
  scheduled_messages: Schema.Array(ScheduledMessage),
});

export function fetchScheduledMessages() {
  return collectPages(async (cursor) => {
    const page = await slackGet("chat.scheduledMessages.list", ScheduledMessagesPage, {
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    return { ...page, items: page.scheduled_messages };
  }, 5);
}

export function scheduleMessage(input: {
  readonly channel: string;
  readonly text: string;
  readonly blocks?: ReadonlyArray<RichTextBlock>;
  /** Epoch seconds. */
  readonly postAt: number;
  readonly threadTs?: string;
  readonly broadcast?: boolean;
}) {
  return slackPost("chat.scheduleMessage", {
    channel: input.channel,
    text: input.text,
    ...(input.blocks ? { blocks: input.blocks } : {}),
    post_at: input.postAt,
    ...(input.threadTs
      ? { thread_ts: input.threadTs, reply_broadcast: input.broadcast === true }
      : {}),
  });
}

export function deleteScheduledMessage(channel: string, id: string) {
  return slackPost("chat.deleteScheduledMessage", {
    channel,
    scheduled_message_id: id,
  });
}

/** The user-token scope Slack wants for writes (mark, join, leave) on this kind of conversation. */
export function writeScope(conversation: SlackConversation) {
  if (conversation.is_im) return "im:write";
  if (conversation.is_mpim) return "mpim:write";
  return conversation.is_private ? "groups:write" : "channels:write";
}

export const isMissingScopeError = (error: unknown) => titlecatErrorCode(error) === "missing_scope";

/** The method isn't on TitleCat's Slack allowlist. */
export const isUnsupportedMethodError = (error: unknown) =>
  titlecatErrorCode(error) === "unsupported_method";

const ProfileResponse = Schema.Struct({ profile: SlackProfile });

/** Fuller than users.list: pronouns and custom fields. */
export async function fetchProfile(user: string, signal?: AbortSignal) {
  return (await slackGet("users.profile.get", ProfileResponse, { user }, signal)).profile;
}

export async function openDirectMessage(user: string) {
  return (await slackPost("conversations.open", { users: user }, ChannelResponse)).channel;
}

const MembersPage = Schema.Struct({ ...pagedFields, members: Schema.Array(Schema.String) });

/** Member IDs, up to `maxPages` pages of 200; `complete` is false when Slack had more. */
export async function fetchConversationMembers(
  channel: string,
  signal?: AbortSignal,
  maxPages = 3,
) {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await slackGet(
      "conversations.members",
      MembersPage,
      { channel, limit: 200, ...(cursor ? { cursor } : {}) },
      signal,
    );
    ids.push(...result.members);
    cursor = nextCursor(result);
    if (cursor === undefined) break;
  }
  return { ids, complete: cursor === undefined };
}

const SlackDnd = Schema.Struct({
  dnd_enabled: optionalBoolean,
  /** Unix seconds of the scheduled pause. */
  next_dnd_start_ts: optionalNumber,
  next_dnd_end_ts: optionalNumber,
  snooze_enabled: optionalBoolean,
  snooze_endtime: optionalNumber,
});
export type SlackDnd = typeof SlackDnd.Type;

const TeamDndResponse = Schema.Struct({ users: Schema.Record(Schema.String, SlackDnd) });

/** Scheduled do-not-disturb hours for up to 50 people in one call, keyed by user ID. */
export async function fetchTeamDnd(users: ReadonlyArray<string>, signal?: AbortSignal) {
  return (await slackGet("dnd.teamInfo", TeamDndResponse, { users: users.join(",") }, signal))
    .users;
}

const FilesResponse = Schema.Struct({ files: Schema.Array(SlackFile) });

export async function fetchConversationFiles(channel: string, signal?: AbortSignal) {
  return (await slackGet("files.list", FilesResponse, { channel, count: 100 }, signal)).files;
}

const FileShares = Schema.optionalKey(
  Schema.Record(Schema.String, Schema.Array(Schema.Struct({ ts: Schema.String }))),
);

const SlackFileInfo = Schema.Struct({
  ...SlackFile.fields,
  permalink_public: optionalString,
  public_url_shared: optionalBoolean,
  shares: Schema.optionalKey(Schema.Struct({ public: FileShares, private: FileShares })),
});
export type SlackFileInfo = typeof SlackFileInfo.Type;

const FileInfoResponse = Schema.Struct({ file: SlackFileInfo });

export async function fetchFileInfo(file: string, signal?: AbortSignal) {
  return (await slackGet("files.info", FileInfoResponse, { file }, signal)).file;
}

/** Turns on the file's public link; Slack refuses when the workspace disables public sharing. */
export async function createPublicFileLink(file: string) {
  return (await slackPost("files.sharedPublicURL", { file }, FileInfoResponse)).file;
}
