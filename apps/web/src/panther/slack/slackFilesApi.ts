import { workspaceRequest } from "../titlecat/workspaceApi";
import type { SlackConversation, SlackFile, SlackMessage } from "./slackApi";

// Slack reads for the file viewer's side panel and the conversation's extra tabs.

function slackGet<A>(path: string, query: Record<string, string | number | boolean>) {
  return (signal?: AbortSignal) =>
    workspaceRequest<A>({
      service: "slack",
      path,
      method: "GET",
      query,
      ...(signal ? { signal } : {}),
    });
}

/** Where a file was posted, as files.info reports it per conversation. */
export interface SlackFileShare {
  readonly ts: string;
  readonly thread_ts?: string;
  readonly reply_count?: number;
  readonly reply_users?: ReadonlyArray<string>;
  readonly latest_reply?: string;
  readonly source?: string;
}

interface FileWithShares extends SlackFile {
  readonly shares?: {
    readonly public?: Readonly<Record<string, ReadonlyArray<SlackFileShare>>>;
    readonly private?: Readonly<Record<string, ReadonlyArray<SlackFileShare>>>;
  };
}

/** The message that shared `file` in `channel`, and its thread. */
export async function fetchFileShare(file: string, channel: string, signal?: AbortSignal) {
  const info = await slackGet<{ file: FileWithShares }>("files.info", { file })(signal);
  const share =
    info.file.shares?.public?.[channel]?.[0] ?? info.file.shares?.private?.[channel]?.[0];
  if (share === undefined) return { file: info.file, share: null, message: null };
  const threadTs = share.thread_ts && share.thread_ts !== share.ts ? share.thread_ts : null;
  const messages =
    threadTs === null
      ? (
          await slackGet<{ messages: ReadonlyArray<SlackMessage> }>("conversations.history", {
            channel,
            oldest: share.ts,
            latest: share.ts,
            inclusive: true,
            limit: 1,
          })(signal)
        ).messages
      : (
          await slackGet<{ messages: ReadonlyArray<SlackMessage> }>("conversations.replies", {
            channel,
            ts: threadTs,
            oldest: share.ts,
            latest: share.ts,
            inclusive: true,
            limit: 2,
          })(signal)
        ).messages;
  return {
    file: info.file,
    share,
    message: messages.find((message) => message.ts === share.ts) ?? null,
  };
}

export interface SlackBookmark {
  readonly id: string;
  readonly title: string;
  readonly link: string;
  readonly emoji?: string;
  readonly icon_url?: string;
  readonly type?: string;
}

export async function fetchBookmarks(channel: string, signal?: AbortSignal) {
  return (
    await slackGet<{ bookmarks: ReadonlyArray<SlackBookmark> }>("bookmarks.list", {
      channel_id: channel,
    })(signal)
  ).bookmarks;
}

/** A tab a channel pins beside Messages: a canvas or list, by file. */
export interface SlackChannelTab {
  readonly id: string;
  readonly type: string;
  readonly label?: string;
  readonly data?: { readonly file_id?: string };
}

/** conversations.info's tab list, which holds the channel's canvas tabs. */
export async function fetchChannelTabs(channel: string, signal?: AbortSignal) {
  const { channel: info } = await slackGet<{
    channel: SlackConversation & {
      readonly properties?: { readonly tabs?: ReadonlyArray<SlackChannelTab> };
    };
  }>("conversations.info", { channel })(signal);
  return info.properties?.tabs ?? [];
}

export async function fetchFileTitle(file: string, signal?: AbortSignal) {
  const info = await slackGet<{ file: SlackFile }>("files.info", { file })(signal);
  return info.file;
}
