import { uploadToTitlecat } from "../titlecat/titlecatAdmin";
import { workspaceRequest } from "../titlecat/workspaceApi";
import type { SlackBlock } from "./blockKit";

export type { SlackBlock } from "./blockKit";
import type { RichTextBlock } from "./slackRichTextCompose";
import { errorMessage } from "../errorMessage";

// Read methods go as GET query strings because Slack ignores JSON bodies on them; write methods
// that document JSON support go as POST bodies.

export interface SlackIdentity {
  readonly user_id: string;
  readonly user: string;
  readonly team_id: string;
  readonly team: string;
  readonly url: string;
}

export interface SlackUser {
  readonly id: string;
  readonly name: string;
  readonly deleted?: boolean;
  readonly is_bot?: boolean;
  readonly is_app_user?: boolean;
  readonly is_admin?: boolean;
  readonly is_owner?: boolean;
  readonly is_primary_owner?: boolean;
  readonly real_name?: string;
  readonly tz?: string;
  readonly profile?: SlackProfile;
}

export interface SlackProfile {
  readonly display_name?: string;
  readonly real_name?: string;
  readonly title?: string;
  readonly pronouns?: string;
  readonly email?: string;
  readonly phone?: string;
  readonly is_custom_image?: boolean | null;
  readonly image_48?: string;
  readonly image_72?: string;
  readonly image_192?: string;
  readonly image_512?: string;
  readonly status_emoji?: string;
  readonly status_text?: string;
  /** Unix seconds when the status clears; 0 when it doesn't. */
  readonly status_expiration?: number;
  readonly bot_id?: string;
  readonly api_app_id?: string;
}

export interface SlackBot {
  readonly id: string;
  readonly name?: string;
  readonly app_id?: string;
  readonly user_id?: string;
  readonly icons?: {
    readonly image_36?: string;
    readonly image_48?: string;
    readonly image_72?: string;
  };
}

export interface SlackConversation {
  readonly id: string;
  readonly name?: string;
  readonly is_channel?: boolean;
  readonly is_group?: boolean;
  readonly is_im?: boolean;
  readonly is_mpim?: boolean;
  readonly is_private?: boolean;
  readonly is_archived?: boolean;
  readonly user?: string;
  readonly topic?: { readonly value: string };
  readonly purpose?: { readonly value: string };
  readonly num_members?: number;
  /** Unix seconds. */
  readonly created?: number;
  readonly creator?: string;
  /** From conversations.info: where Slack's own apps have read up to; zero when never read. */
  readonly last_read?: string;
}

export interface SlackReaction {
  readonly name: string;
  readonly count: number;
  readonly users: ReadonlyArray<string>;
}

export interface SlackFile {
  readonly id: string;
  readonly name?: string;
  readonly title?: string;
  readonly mimetype?: string;
  readonly filetype?: string;
  readonly pretty_type?: string;
  readonly size?: number;
  readonly permalink?: string;
  readonly mode?: string;
  readonly user?: string;
  /** Unix seconds. */
  readonly created?: number;
  readonly url_private?: string;
  readonly url_private_download?: string;
  readonly original_w?: number;
  readonly original_h?: number;
  readonly thumb_360?: string;
  readonly thumb_480?: string;
  readonly thumb_720?: string;
  readonly thumb_1024?: string;
  /** A first-page image for PDFs and documents Slack can render. */
  readonly thumb_pdf?: string;
  readonly thumb_video?: string;
  readonly thumb_video_w?: number;
  readonly thumb_video_h?: number;
  readonly duration_ms?: number;
}

export interface SlackAttachment {
  readonly fallback?: string;
  readonly color?: string;
  readonly service_name?: string;
  readonly service_icon?: string;
  readonly from_url?: string;
  readonly original_url?: string;
  readonly image_url?: string;
  readonly thumb_url?: string;
  readonly is_msg_unfurl?: boolean;
  readonly pretext?: string;
  readonly title?: string;
  readonly title_link?: string;
  readonly text?: string;
  readonly author_name?: string;
  readonly footer?: string;
  readonly fields?: ReadonlyArray<{
    readonly title?: string;
    readonly value?: string;
    readonly short?: boolean;
  }>;
  readonly author_icon?: string;
  readonly author_link?: string;
  readonly footer_icon?: string;
  readonly blocks?: ReadonlyArray<SlackBlock>;
  readonly is_app_unfurl?: boolean;
  readonly app_unfurl_url?: string;
  readonly bot_id?: string;
  readonly app_id?: string;
}

export interface SlackMessage {
  readonly type?: string;
  readonly subtype?: string;
  readonly ts: string;
  readonly user?: string;
  readonly bot_id?: string;
  readonly app_id?: string;
  readonly username?: string;
  readonly bot_profile?: {
    readonly name?: string;
    readonly app_id?: string;
    readonly user_id?: string;
    readonly icons?: { readonly image_48?: string; readonly image_72?: string };
  };
  readonly icons?: { readonly image_48?: string };
  readonly text?: string;
  readonly thread_ts?: string;
  readonly reply_count?: number;
  readonly reply_users?: ReadonlyArray<string>;
  readonly latest_reply?: string;
  readonly edited?: { readonly user: string; readonly ts: string };
  readonly reactions?: ReadonlyArray<SlackReaction>;
  readonly files?: ReadonlyArray<SlackFile>;
  readonly blocks?: ReadonlyArray<SlackBlock>;
  readonly attachments?: ReadonlyArray<SlackAttachment>;
  /** Who added the person, on `channel_join` and `group_join`. */
  readonly inviter?: string;
  /** The new values on `channel_topic`, `channel_purpose` and `channel_name`. */
  readonly topic?: string;
  readonly purpose?: string;
  readonly name?: string;
  readonly old_name?: string;
  /** The call on a `huddle_thread` message. */
  readonly room?: SlackHuddleRoom;
}

export interface SlackHuddleRoom {
  readonly id: string;
  /** Unix seconds. */
  readonly date_start?: number;
  readonly date_end?: number;
  readonly has_ended?: boolean;
  /** Who is in the huddle now. */
  readonly participants?: ReadonlyArray<string>;
  /** Everyone who was in it. */
  readonly participant_history?: ReadonlyArray<string>;
  readonly huddle_link?: string;
}

interface Paged {
  readonly response_metadata?: { readonly next_cursor?: string };
}

const nextCursor = (page: Paged) => page.response_metadata?.next_cursor || undefined;

function slackGet<A>(
  path: string,
  query: Record<string, string | number | boolean>,
  signal?: AbortSignal,
) {
  return workspaceRequest<A>({
    service: "slack",
    path,
    method: "GET",
    query,
    ...(signal ? { signal } : {}),
  });
}

function slackPost<A>(path: string, body: Record<string, unknown>) {
  return workspaceRequest<A>({ service: "slack", path, method: "POST", body });
}

export function fetchIdentity(signal?: AbortSignal) {
  return slackGet<SlackIdentity>("auth.test", {}, signal);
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

export function fetchUsers(signal?: AbortSignal) {
  return collectPages(async (cursor) => {
    const page = await slackGet<Paged & { members: SlackUser[] }>(
      "users.list",
      { limit: 200, ...(cursor ? { cursor } : {}) },
      signal,
    );
    return { ...page, items: page.members };
  }, 25);
}

export async function fetchUser(user: string) {
  return (await slackGet<{ user: SlackUser }>("users.info", { user })).user;
}

export async function fetchBot(bot: string) {
  return (await slackGet<{ bot: SlackBot }>("bots.info", { bot })).bot;
}

export function fetchMyConversations(signal?: AbortSignal) {
  return collectPages(async (cursor) => {
    const page = await slackGet<Paged & { channels: SlackConversation[] }>(
      "users.conversations",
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
    await slackGet<{ channel: SlackConversation }>("conversations.info", {
      channel,
      include_num_members: true,
    })
  ).channel;
}

export interface HistoryPage {
  readonly messages: ReadonlyArray<SlackMessage>;
  readonly has_more?: boolean;
  readonly response_metadata?: { readonly next_cursor?: string };
}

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
  return slackGet<HistoryPage>(
    "conversations.history",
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
    const page = await slackGet<HistoryPage>(
      "conversations.replies",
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

export interface SearchMatch {
  readonly ts: string;
  readonly text?: string;
  readonly user?: string;
  readonly username?: string;
  readonly permalink?: string;
  readonly channel?: {
    readonly id: string;
    readonly name?: string;
    readonly is_im?: boolean;
    readonly is_mpim?: boolean;
    readonly is_private?: boolean;
  };
  readonly blocks?: ReadonlyArray<SlackBlock>;
  readonly attachments?: ReadonlyArray<SlackAttachment>;
  readonly files?: ReadonlyArray<SlackFile>;
}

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
  const result = await slackGet<{
    messages: {
      matches: SearchMatch[];
      paging?: { pages?: number; page?: number };
      total?: number;
    };
  }>(
    "search.messages",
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

export async function postMessage(input: {
  readonly channel: string;
  readonly text: string;
  readonly blocks?: ReadonlyArray<RichTextBlock>;
  readonly threadTs?: string;
  readonly broadcast?: boolean;
}) {
  const result = await slackPost<{ message: SlackMessage; ts: string }>("chat.postMessage", {
    channel: input.channel,
    text: input.text,
    ...(input.blocks ? { blocks: input.blocks } : {}),
    ...(input.threadTs
      ? { thread_ts: input.threadTs, reply_broadcast: input.broadcast === true }
      : {}),
  });
  return result.message;
}

export function updateMessage(channel: string, ts: string, text: string) {
  return slackPost<{ text: string }>("chat.update", { channel, ts, text });
}

export function deleteMessage(channel: string, ts: string) {
  return slackPost<unknown>("chat.delete", { channel, ts });
}

export async function fetchPermalink(channel: string, ts: string) {
  return (await slackGet<{ permalink: string }>("chat.getPermalink", { channel, message_ts: ts }))
    .permalink;
}

export function setReaction(channel: string, ts: string, name: string, on: boolean) {
  return slackPost<unknown>(on ? "reactions.add" : "reactions.remove", {
    channel,
    timestamp: ts,
    name,
  });
}

/** Largest upload TitleCat relays to Slack. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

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
  const reserved = await slackGet<{ upload_url: string; file_id: string }>(
    "files.getUploadURLExternal",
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
  return slackPost<unknown>("files.completeUploadExternal", {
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

export interface SlackUserGroup {
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly date_delete?: number;
  /** Member IDs, so Activity can tell which groups' mentions are yours. */
  readonly users?: ReadonlyArray<string>;
}

export async function fetchUserGroups(signal?: AbortSignal) {
  const result = await slackGet<{ usergroups: SlackUserGroup[] }>(
    "usergroups.list",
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
    const page = await slackGet<HistoryPage>("conversations.history", {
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
  return slackPost<unknown>("conversations.mark", { channel, ts });
}

export async function joinConversation(channel: string) {
  return (await slackPost<{ channel: SlackConversation }>("conversations.join", { channel }))
    .channel;
}

export function leaveConversation(channel: string) {
  return slackPost<unknown>("conversations.leave", { channel });
}

export function closeConversation(channel: string) {
  return slackPost<unknown>("conversations.close", { channel });
}

export async function createConversation(name: string, isPrivate: boolean) {
  return (
    await slackPost<{ channel: SlackConversation }>("conversations.create", {
      name,
      is_private: isPrivate,
    })
  ).channel;
}

export type SlackPresence = "active" | "away";

export async function fetchPresence(user: string, signal?: AbortSignal) {
  return (await slackGet<{ presence: SlackPresence }>("users.getPresence", { user }, signal))
    .presence;
}

export interface ScheduledMessage {
  readonly id: string;
  readonly channel_id: string;
  /** Epoch seconds. */
  readonly post_at: number;
  readonly date_created: number;
  readonly text?: string;
}

export function fetchScheduledMessages() {
  return collectPages(async (cursor) => {
    const page = await slackGet<Paged & { scheduled_messages: ScheduledMessage[] }>(
      "chat.scheduledMessages.list",
      { limit: 100, ...(cursor ? { cursor } : {}) },
    );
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
  return slackPost<{ scheduled_message_id: string; post_at: number }>("chat.scheduleMessage", {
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
  return slackPost<unknown>("chat.deleteScheduledMessage", {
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

export const isMissingScopeError = (error: unknown) => /missing_scope/.test(errorMessage(error));

/** TitleCat's allowlist refused the method: the backend that proxies it hasn't deployed yet. */
export const isUnsupportedMethodError = (error: unknown) =>
  /Unsupported Slack method/i.test(errorMessage(error));

/** Fuller than users.list: pronouns and custom fields. */
export async function fetchProfile(user: string, signal?: AbortSignal) {
  return (await slackGet<{ profile: SlackProfile }>("users.profile.get", { user }, signal)).profile;
}

export async function openDirectMessage(user: string) {
  return (await slackPost<{ channel: SlackConversation }>("conversations.open", { users: user }))
    .channel;
}

/** Member IDs, up to `maxPages` pages of 200; `complete` is false when Slack had more. */
export async function fetchConversationMembers(
  channel: string,
  signal?: AbortSignal,
  maxPages = 3,
) {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const result = await slackGet<Paged & { members: string[] }>(
      "conversations.members",
      { channel, limit: 200, ...(cursor ? { cursor } : {}) },
      signal,
    );
    ids.push(...result.members);
    cursor = nextCursor(result);
    if (cursor === undefined) break;
  }
  return { ids, complete: cursor === undefined };
}

export interface SlackDnd {
  readonly dnd_enabled?: boolean;
  /** Unix seconds of the scheduled pause. */
  readonly next_dnd_start_ts?: number;
  readonly next_dnd_end_ts?: number;
  readonly snooze_enabled?: boolean;
  readonly snooze_endtime?: number;
}

export function fetchDnd(user: string, signal?: AbortSignal) {
  return slackGet<SlackDnd>("dnd.info", { user }, signal);
}

export async function fetchConversationFiles(channel: string, signal?: AbortSignal) {
  return (
    await slackGet<{ files: ReadonlyArray<SlackFile> }>(
      "files.list",
      { channel, count: 100 },
      signal,
    )
  ).files;
}

export interface SlackFileInfo extends SlackFile {
  readonly permalink_public?: string;
  readonly public_url_shared?: boolean;
  readonly shares?: {
    readonly public?: Readonly<Record<string, ReadonlyArray<{ readonly ts: string }>>>;
    readonly private?: Readonly<Record<string, ReadonlyArray<{ readonly ts: string }>>>;
  };
}

export async function fetchFileInfo(file: string, signal?: AbortSignal) {
  return (await slackGet<{ file: SlackFileInfo }>("files.info", { file }, signal)).file;
}

/** Turns on the file's public link; Slack refuses when the workspace disables public sharing. */
export async function createPublicFileLink(file: string) {
  return (await slackPost<{ file: SlackFileInfo }>("files.sharedPublicURL", { file })).file;
}
