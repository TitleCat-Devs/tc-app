import { markKey, markRead } from "./readState";
import type { SearchMatch, SlackMessage, SlackUser } from "./slackApi";
import { compareTs, threadTsFromPermalink, userLabel } from "./slackLogic";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { listKey, loadList, type ListTarget } from "./slackStore";

// Slack has no "threads you follow" API for user tokens, so the Threads view starts from a search
// of your replies and loads each thread with conversations.replies as its card nears the screen.

export interface ThreadRef extends ListTarget {
  readonly threadTs: string;
  readonly key: string;
  /** Your newest reply, the thread's activity until its replies load. */
  readonly myLatestTs: string;
  /** That reply as search returned it, shown while the thread loads. */
  readonly myLatest: SlackMessage;
  readonly channelInfo: NonNullable<SearchMatch["channel"]>;
}

/** One entry per thread among your replies, newest reply first. */
export function threadsFromReplies(matches: ReadonlyArray<SearchMatch>): ThreadRef[] {
  const threads = new Map<string, ThreadRef>();
  for (const match of matches) {
    if (match.channel === undefined) continue;
    const threadTs = threadTsFromPermalink(match.permalink) ?? match.ts;
    const target = { channel: match.channel.id, threadTs };
    const key = listKey(target);
    const known = threads.get(key);
    if (known !== undefined && compareTs(known.myLatestTs, match.ts) >= 0) continue;
    const { channel, permalink: _permalink, ...reply } = match;
    threads.set(key, {
      ...target,
      key,
      myLatestTs: match.ts,
      myLatest: reply,
      channelInfo: channel,
    });
  }
  return [...threads.values()];
}

/** Slack returns the parent with your thread read cursor for followed threads. */
type ThreadParent = SlackMessage & { readonly last_read?: string };

const newer = (a: string | undefined, b: string | undefined) =>
  a === undefined ? b : b === undefined || compareTs(a, b) >= 0 ? a : b;

export const threadReadKey = (team: string, thread: ListTarget) => markKey(team, listKey(thread));

/**
 * Where you've read a thread up to: the later of this device's mark, Slack's cursor and your own
 * newest reply. Undefined means nothing to compare against, so the thread counts as read.
 */
export function threadReadTs(
  messages: ReadonlyArray<SlackMessage>,
  me: string,
  localMark: string | undefined,
): string | undefined {
  const [parent] = messages as ReadonlyArray<ThreadParent>;
  const mine = messages.findLast((message) => message.user === me)?.ts;
  return newer(newer(localMark, parent?.last_read), mine);
}

export function unreadReplies(
  messages: ReadonlyArray<SlackMessage>,
  me: string,
  readTs: string | undefined,
): number {
  if (readTs === undefined) return 0;
  return messages
    .slice(1)
    .filter((message) => message.user !== me && compareTs(message.ts, readTs) > 0).length;
}

export function markThreadRead(team: string, thread: ListTarget, latestTs: string) {
  markRead(threadReadKey(team, thread), latestTs);
}

const participantIds = (messages: ReadonlyArray<SlackMessage>) => {
  const [parent] = messages;
  return new Set([
    ...(parent?.user ? [parent.user] : []),
    ...(parent?.reply_users ?? []),
    ...messages.flatMap((message) => (message.user ? [message.user] : [])),
  ]);
};

/** Whether someone in `people` wrote in the thread, or is the other person in its DM. */
export function threadInvolves(
  messages: ReadonlyArray<SlackMessage>,
  people: ReadonlySet<string>,
  dmUser: string | undefined,
): boolean {
  if (dmUser !== undefined && people.has(dmUser)) return true;
  return [...participantIds(messages)].some((id) => people.has(id));
}

/** "Ana, Bo and you", like the header of a Slack thread card. */
export function threadParticipants(
  messages: ReadonlyArray<SlackMessage>,
  users: ReadonlyMap<string, SlackUser>,
  me: string,
): string {
  const ids = participantIds(messages);
  ids.delete(me);
  const names = [...ids].map((id) => userLabel(id, users));
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} others`] : names;
  return shown.length === 0 ? "You" : `${shown.join(", ")} and you`;
}

// Replies load a couple at a time and only for cards near the screen, to stay under the admin
// server's per-employee Slack rate limit. A thread loaded recently isn't fetched again.
const CONCURRENCY = 2;
const FRESH_MS = 2 * 60_000;
const queue: ListTarget[] = [];
/** Queued or loading. */
const requested = new Set<string>();
const loadedAt = new Map<string, number>();
const nearScreen = new Map<string, ListTarget>();
let running = 0;

onTitlecatSessionReset(() => {
  queue.length = 0;
  requested.clear();
  loadedAt.clear();
});

function pump() {
  while (running < CONCURRENCY && queue.length > 0) {
    const target = queue.shift()!;
    const key = listKey(target);
    running++;
    void loadList(target).finally(() => {
      loadedAt.set(key, Date.now());
      requested.delete(key);
      running--;
      pump();
    });
  }
}

function request(target: ListTarget) {
  const key = listKey(target);
  const at = loadedAt.get(key);
  if (requested.has(key) || (at !== undefined && Date.now() - at < FRESH_MS)) return;
  requested.add(key);
  queue.push(target);
  pump();
}

/** A card came near the screen. */
export function showThread(target: ListTarget) {
  nearScreen.set(listKey(target), target);
  request(target);
}

/** A card left the screen; it's dropped from the queue if its turn hasn't come. */
export function hideThread(target: ListTarget) {
  const key = listKey(target);
  nearScreen.delete(key);
  const index = queue.findIndex((item) => listKey(item) === key);
  if (index === -1) return;
  queue.splice(index, 1);
  requested.delete(key);
}

/** Loads threads whether or not their cards are on screen, through the same queue. */
export function requestThreads(targets: ReadonlyArray<ListTarget>) {
  for (const target of targets) request(target);
}

/** Refresh: cards on screen fetch now, the rest when they're next near the screen. */
export function refreshThreads() {
  loadedAt.clear();
  for (const target of nearScreen.values()) request(target);
}
