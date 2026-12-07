import type { SearchMatch, SlackConversation, SlackMessage } from "./slackApi";
import {
  compareTs,
  isUnread,
  membershipKind,
  messageBodies,
  threadTsFromPermalink,
} from "./slackLogic";

// Slack's Activity inbox, built from what Panther already has: the Mentions search, each
// conversation's newest message from the unread checks, loaded histories, and your threads.
// Slack's search doesn't index @channel, @here or group mentions, so those come from messages
// already in memory.

export type ActivityTab = "all" | "dms" | "mentions" | "threads";

export interface ActivityItem {
  readonly key: string;
  readonly kind: "mention" | "dm" | "thread";
  readonly channel: string;
  /** The channel's name from search, for channels you aren't in. */
  readonly channelName: string | null;
  readonly message: SlackMessage;
  /** The thread the message is a reply in. */
  readonly threadTs: string | null;
  /** How a mention reached you: "@channel", "@here", "@everyone" or a user group ID; null is you. */
  readonly via: string | null;
  /** Unread replies, on thread rows. */
  readonly newReplies: number;
  readonly unread: boolean;
}

export interface ActivityThread {
  readonly channel: string;
  readonly threadTs: string;
  /** The parent first, as conversations.replies returns them. */
  readonly messages: ReadonlyArray<SlackMessage>;
  readonly readTs: string | undefined;
}

export interface ActivitySources {
  readonly me: string;
  readonly myGroups: ReadonlySet<string>;
  readonly conversations: ReadonlyMap<string, SlackConversation>;
  readonly hidden: ReadonlySet<string>;
  readonly mentions: ReadonlyArray<SearchMatch>;
  /** Messages in memory: each conversation's newest and its loaded history. */
  readonly messages: ReadonlyArray<{ readonly channel: string; readonly message: SlackMessage }>;
  readonly threads: ReadonlyArray<ActivityThread>;
  /** Where you've read up to: the conversation, or the thread when `threadTs` is set. */
  readonly readTs: (channel: string, threadTs: string | null) => string | undefined;
}

const bodies = new WeakMap<object, string>();

/** The message as mrkdwn, with bots' blocks and attachments; cached per message. */
export function activityText(message: SlackMessage): string {
  let text = bodies.get(message);
  if (text === undefined) {
    text = messageBodies(message).join("\n");
    bodies.set(message, text);
  }
  return text;
}

const BROADCAST = /<!(channel|here|everyone)\b/;
const GROUP = /<!subteam\^([A-Z0-9]+)/g;

/** Whether a message mentions you, and how; undefined when it doesn't. */
export function mentionVia(
  message: SlackMessage,
  me: string,
  myGroups: ReadonlySet<string>,
): string | null | undefined {
  const text = activityText(message);
  if (text.includes(`<@${me}>`) || text.includes(`<@${me}|`)) return null;
  const broadcast = BROADCAST.exec(text)?.[1];
  if (broadcast !== undefined) return `@${broadcast}`;
  for (const match of text.matchAll(GROUP)) {
    if (myGroups.has(match[1]!)) return match[1]!;
  }
  return undefined;
}

const replyThread = (message: SlackMessage) =>
  message.thread_ts !== undefined && message.thread_ts !== message.ts ? message.thread_ts : null;

const isDirect = (conversation: SlackConversation | SearchMatch["channel"] | undefined) =>
  conversation?.is_im === true || conversation?.is_mpim === true;

export function buildActivity(sources: ActivitySources): ActivityItem[] {
  const { me, conversations } = sources;
  const items = new Map<string, ActivityItem>();
  const unread = (channel: string, threadTs: string | null, ts: string) =>
    isUnread(
      ts,
      (threadTs === null ? undefined : sources.readTs(channel, threadTs)) ??
        sources.readTs(channel, null),
    );
  const add = (
    channel: string,
    message: SlackMessage,
    threadTs: string | null,
    via: string | null,
    direct: boolean,
    channelName: string | null = null,
  ) => {
    const key = `${channel}:${message.ts}`;
    if (items.has(key)) return;
    items.set(key, {
      key,
      kind: direct ? "dm" : "mention",
      channel,
      channelName,
      message,
      threadTs,
      via,
      newReplies: 0,
      unread: unread(channel, threadTs, message.ts),
    });
  };

  // In-memory copies first: they carry blocks and edits the search index may not have yet.
  const newestDirect = new Map<string, SlackMessage>();
  for (const { channel, message } of sources.messages) {
    if (message.user === me || membershipKind(message) !== null) continue;
    const conversation = conversations.get(channel);
    if (isDirect(conversation)) {
      if (sources.hidden.has(channel) || replyThread(message) !== null) continue;
      const newest = newestDirect.get(channel);
      if (newest === undefined || compareTs(message.ts, newest.ts) > 0) {
        newestDirect.set(channel, message);
      }
      continue;
    }
    const via = mentionVia(message, me, sources.myGroups);
    if (via !== undefined) add(channel, message, replyThread(message), via, false);
  }
  for (const [channel, message] of newestDirect) add(channel, message, null, null, true);

  for (const match of sources.mentions) {
    const channel = match.channel;
    if (channel === undefined || match.user === me) continue;
    const threadTs = threadTsFromPermalink(match.permalink);
    const message: SlackMessage = {
      ts: match.ts,
      ...(match.text === undefined ? {} : { text: match.text }),
      ...(match.user === undefined ? {} : { user: match.user }),
      ...(match.username === undefined ? {} : { username: match.username }),
      ...(match.blocks === undefined ? {} : { blocks: match.blocks }),
      ...(match.attachments === undefined ? {} : { attachments: match.attachments }),
      ...(match.files === undefined ? {} : { files: match.files }),
      ...(threadTs === null ? {} : { thread_ts: threadTs }),
    };
    add(
      channel.id,
      message,
      threadTs === match.ts ? null : threadTs,
      null,
      isDirect(conversations.get(channel.id) ?? channel),
      channel.name ?? null,
    );
  }

  for (const thread of sources.threads) {
    const [parent, ...replies] = thread.messages;
    if (parent === undefined) continue;
    const joined = parent.user === me ? parent.ts : replies.find((reply) => reply.user === me)?.ts;
    const theirs = replies.filter(
      (reply) => reply.user !== me && (joined === undefined || compareTs(reply.ts, joined) > 0),
    );
    const newest = theirs.at(-1);
    if (newest === undefined || items.has(`${thread.channel}:${newest.ts}`)) continue;
    const fresh = theirs.filter((reply) => isUnread(reply.ts, thread.readTs)).length;
    items.set(`${thread.channel}/${thread.threadTs}`, {
      key: `${thread.channel}/${thread.threadTs}`,
      kind: "thread",
      channel: thread.channel,
      channelName: null,
      message: newest,
      threadTs: thread.threadTs,
      via: null,
      newReplies: fresh,
      unread: fresh > 0,
    });
  }

  return [...items.values()].sort((a, b) => compareTs(b.message.ts, a.message.ts));
}

const TAB_KINDS: Readonly<Record<ActivityTab, ActivityItem["kind"] | null>> = {
  all: null,
  dms: "dm",
  mentions: "mention",
  threads: "thread",
};

export function filterActivity(
  items: ReadonlyArray<ActivityItem>,
  tab: ActivityTab,
  unreadsOnly: boolean,
): ActivityItem[] {
  const kind = TAB_KINDS[tab];
  return items.filter(
    (item) => (kind === null || item.kind === kind) && (!unreadsOnly || item.unread),
  );
}
