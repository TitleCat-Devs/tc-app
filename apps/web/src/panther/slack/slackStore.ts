import { useSyncExternalStore } from "react";

import { isTitlecatNotConnected } from "../titlecat/titlecatAdmin";
import {
  closeConversation,
  createConversation,
  deleteMessage,
  fetchBot,
  fetchConversation,
  fetchHistory,
  fetchIdentity,
  fetchLatestMessage,
  fetchMyConversations,
  fetchReplies,
  fetchUser,
  fetchUsers,
  isMissingScopeError,
  joinConversation,
  leaveConversation,
  markConversation,
  postMessage,
  searchMessages,
  setReaction,
  shareUploads,
  updateMessage,
  uploadFile,
  writeScope,
  type SearchMatch,
  type SlackBot,
  type SlackConversation,
  type SlackIdentity,
  type SlackMessage,
  type SlackUser,
} from "./slackApi";
import type { RichTextBlock } from "./slackRichTextCompose";
import { markKey, markRead, seedMarks, useReadMarks } from "./readState";
import {
  applyNewestPage,
  compareTs,
  isUnread,
  mergeMessages,
  tsToDate,
  unresolvedUserIds,
} from "./slackLogic";
import { syncSlackSidebar, updateSlackSidebar, useSlackSidebar } from "./slackSidebarStore";

// One store for the Slack page, kept across navigation so returning to a conversation renders
// its cached history at once while a refresh runs.

export interface SlackDirectory {
  readonly identity: SlackIdentity;
  readonly users: ReadonlyMap<string, SlackUser>;
  /** Apps looked up with bots.info for messages that carry only a bot_id. */
  readonly bots: ReadonlyMap<string, SlackBot>;
  readonly conversations: ReadonlyArray<SlackConversation>;
  readonly conversationsById: ReadonlyMap<string, SlackConversation>;
  readonly latest: ReadonlyMap<string, string>;
}

export type DirectoryState =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "error"; readonly message: string; readonly needsConnection: boolean }
  | { readonly status: "ready"; readonly directory: SlackDirectory };

export interface PendingMessage {
  readonly id: string;
  readonly text: string;
  readonly blocks: ReadonlyArray<RichTextBlock> | null;
  readonly broadcast: boolean;
  readonly file: File | null;
  /** Files already uploaded from the composer, shared with this message. */
  readonly uploads: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly status: "sending" | "failed";
  readonly error: string | null;
}

export interface ListState {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly error: string | null;
  readonly messages: ReadonlyArray<SlackMessage>;
  readonly cursor: string | null;
  readonly hasMore: boolean;
  readonly loadingOlder: boolean;
  readonly pending: ReadonlyArray<PendingMessage>;
  /** A jump target that wasn't within the history this view pages through. */
  readonly missingFocusTs: string | null;
}

export interface SearchState {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly error: string | null;
  readonly query: string;
  readonly matches: ReadonlyArray<SearchMatch>;
}

interface SlackState {
  readonly directory: DirectoryState;
  readonly lists: Readonly<Record<string, ListState>>;
  readonly searches: Readonly<Record<string, SearchState>>;
  /** Scopes Slack refused at call time, beyond what TitleCat reports missing. */
  readonly refusedScopes: ReadonlyArray<string>;
}

export const EMPTY_LIST: ListState = {
  status: "idle",
  error: null,
  messages: [],
  cursor: null,
  hasMore: false,
  loadingOlder: false,
  pending: [],
  missingFocusTs: null,
};

export const EMPTY_SEARCH: SearchState = { status: "idle", error: null, query: "", matches: [] };

let state: SlackState = {
  directory: { status: "idle" },
  lists: {},
  searches: {},
  refusedScopes: [],
};
const listeners = new Set<() => void>();

function setState(next: (current: SlackState) => SlackState) {
  state = next(state);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSlackState<A>(select: (state: SlackState) => A): A {
  return useSyncExternalStore(
    subscribe,
    () => select(state),
    () => select(state),
  );
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 409 from the admin server means Slack isn't connected; Slack's own auth errors mean the grant lapsed. */
const needsSlackConnection = (error: unknown) =>
  isTitlecatNotConnected(error) ||
  /invalid_auth|token_revoked|token_expired|not_authed|account_inactive/.test(errorMessage(error));

async function mapLimit<A, B>(
  items: ReadonlyArray<A>,
  limit: number,
  run: (item: A) => Promise<B>,
) {
  const results: B[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const readyDirectory = () =>
  state.directory.status === "ready" ? state.directory.directory : null;

function updateDirectory(update: (directory: SlackDirectory) => SlackDirectory) {
  setState((current) =>
    current.directory.status === "ready"
      ? {
          ...current,
          directory: { status: "ready", directory: update(current.directory.directory) },
        }
      : current,
  );
}

const isVisibleConversation = (
  conversation: SlackConversation,
  users: ReadonlyMap<string, SlackUser>,
) =>
  !conversation.is_archived && !(conversation.is_im && users.get(conversation.user ?? "")?.deleted);

let refreshTick = 0;
// Each refresh checks a small rotating batch so unread markers never burst through the admin
// server's per-employee rate limit; conversations not yet checked go first.
const LATEST_BATCH = 12;
let latestCursor = 0;

/** Newest-message timestamps for the sidebar's unread markers; quiet DMs refresh less often. */
async function refreshLatest(directory: SlackDirectory, everything: boolean) {
  const quietCutoff = Date.now() - 14 * 86_400_000;
  const eligible = directory.conversations.filter((conversation) => {
    if (everything) return true;
    const latest = directory.latest.get(conversation.id);
    return latest === undefined || tsToDate(latest).getTime() > quietCutoff;
  });
  const unchecked = eligible.filter((conversation) => !directory.latest.has(conversation.id));
  const checked = eligible.filter((conversation) => directory.latest.has(conversation.id));
  const rotated =
    checked.length === 0
      ? []
      : [
          ...checked.slice(latestCursor % checked.length),
          ...checked.slice(0, latestCursor % checked.length),
        ];
  const due = [...unchecked, ...rotated].slice(0, LATEST_BATCH);
  latestCursor += Math.max(0, LATEST_BATCH - unchecked.length);
  const results = await mapLimit(due, 3, async (conversation) => {
    const message = await fetchLatestMessage(conversation.id).catch(() => undefined);
    return { id: conversation.id, message };
  });
  const found = results.flatMap(({ id, message }) => (message ? [{ id, message }] : []));
  updateDirectory((current) => ({
    ...current,
    latest: new Map([
      ...current.latest,
      ...found.map(({ id, message }) => [id, message.ts] as const),
    ]),
  }));
  const team = directory.identity.team_id;
  seedMarks(Object.fromEntries(found.map(({ id, message }) => [markKey(team, id), message.ts])));
  // What you sent from Slack's own apps is read by definition.
  for (const { id, message } of found) {
    if (message.user === directory.identity.user_id) markRead(markKey(team, id), message.ts);
  }
}

export async function loadDirectory() {
  if (state.directory.status === "loading") return;
  setState((current) => ({ ...current, directory: { status: "loading" } }));
  try {
    const [identity, users, conversations] = await Promise.all([
      fetchIdentity(),
      fetchUsers(),
      fetchMyConversations(),
    ]);
    const userMap = new Map(users.map((user) => [user.id, user]));
    const visible = conversations.filter((conversation) =>
      isVisibleConversation(conversation, userMap),
    );
    const directory: SlackDirectory = {
      identity,
      users: userMap,
      bots: new Map(),
      conversations: visible,
      conversationsById: new Map(visible.map((conversation) => [conversation.id, conversation])),
      latest: new Map(),
    };
    setState((current) => ({ ...current, directory: { status: "ready", directory } }));
    void ensureUsers(visible.map((conversation) => conversation.user));
    void refreshLatest(directory, true);
    void loadMentions();
    void syncSlackSidebar();
  } catch (error) {
    setState((current) => ({
      ...current,
      directory: {
        status: "error",
        message: errorMessage(error),
        needsConnection: needsSlackConnection(error),
      },
    }));
  }
}

/** The two-minute sidebar refresh: membership, newest messages and mentions. */
export async function refreshSidebar() {
  const directory = readyDirectory();
  if (directory === null) return;
  refreshTick++;
  const conversations = await fetchMyConversations().catch(() => null);
  if (conversations !== null) {
    updateDirectory((current) => {
      const visible = conversations.filter((conversation) =>
        isVisibleConversation(conversation, current.users),
      );
      return {
        ...current,
        conversations: visible,
        conversationsById: new Map([
          ...current.conversationsById,
          ...visible.map((conversation) => [conversation.id, conversation] as const),
        ]),
      };
    });
  }
  void syncSlackSidebar();
  const current = readyDirectory();
  if (current !== null) await refreshLatest(current, refreshTick % 10 === 0);
  await loadMentions();
}

const requestedUsers = new Set<string>();

/** Fetches people users.list missed (Slack Connect guests, bots, DM partners from other teams). */
async function ensureUsers(ids: Iterable<string | undefined>) {
  const directory = readyDirectory();
  if (directory === null) return;
  const missing = unresolvedUserIds(ids, directory.users).filter((id) => !requestedUsers.has(id));
  if (missing.length === 0) return;
  for (const id of missing) requestedUsers.add(id);
  const fetched = await mapLimit(missing.slice(0, 40), 4, (id) => fetchUser(id).catch(() => null));
  const users = fetched.filter((user): user is SlackUser => user !== null);
  if (users.length === 0) return;
  updateDirectory((current) => ({
    ...current,
    users: new Map([...current.users, ...users.map((user) => [user.id, user] as const)]),
  }));
}

const requestedBots = new Set<string>();

/** Names and icons for app messages that carry only a bot_id. */
async function ensureBots(messages: ReadonlyArray<SlackMessage>) {
  const directory = readyDirectory();
  if (directory === null) return;
  const missing = [
    ...new Set(
      messages.flatMap((message) =>
        message.bot_id !== undefined &&
        message.username === undefined &&
        message.bot_profile?.name === undefined &&
        !directory.bots.has(message.bot_id) &&
        !requestedBots.has(message.bot_id)
          ? [message.bot_id]
          : [],
      ),
    ),
  ];
  if (missing.length === 0) return;
  for (const id of missing) requestedBots.add(id);
  const fetched = await mapLimit(missing.slice(0, 20), 4, (id) => fetchBot(id).catch(() => null));
  const bots = fetched.filter((bot): bot is SlackBot => bot !== null);
  if (bots.length === 0) return;
  updateDirectory((current) => ({
    ...current,
    bots: new Map([...current.bots, ...bots.map((bot) => [bot.id, bot] as const)]),
  }));
}

const requestedConversations = new Set<string>();

/** Looks up a conversation you're not a member of (a search hit in a public channel) for its name. */
export async function ensureConversation(channel: string) {
  const directory = readyDirectory();
  if (
    directory === null ||
    directory.conversationsById.has(channel) ||
    requestedConversations.has(channel)
  )
    return;
  requestedConversations.add(channel);
  const conversation = await fetchConversation(channel).catch(() => null);
  if (conversation === null) return;
  updateDirectory((current) => ({
    ...current,
    conversationsById: new Map(current.conversationsById).set(conversation.id, conversation),
  }));
}

function noteLatest(channel: string, ts: string) {
  updateDirectory((current) => {
    const known = current.latest.get(channel);
    if (known !== undefined && compareTs(known, ts) >= 0) return current;
    return { ...current, latest: new Map(current.latest).set(channel, ts) };
  });
}

const newestTs = (directory: SlackDirectory, channel: string) => {
  const loaded = state.lists[channel]?.messages.at(-1)?.ts;
  const latest = directory.latest.get(channel);
  if (loaded === undefined || latest === undefined) return loaded ?? latest;
  return compareTs(loaded, latest) >= 0 ? loaded : latest;
};

/** Marks a conversation read up to its newest loaded message. */
export function markConversationRead(channel: string) {
  const directory = readyDirectory();
  if (directory === null) return;
  const newest = newestTs(directory, channel);
  if (newest !== undefined) markRead(markKey(directory.identity.team_id, channel), newest);
}

/** Notes a scope Slack refused so the sidebar offers a reconnect instead of failing again. */
function noteRefusedScope(error: unknown, scope: string) {
  if (!isMissingScopeError(error) || state.refusedScopes.includes(scope)) return;
  setState((current) => ({ ...current, refusedScopes: [...current.refusedScopes, scope] }));
}

/** Forgets refused scopes after a reconnect, so the actions are offered again. */
export function clearRefusedScopes() {
  setState((current) => ({ ...current, refusedScopes: [] }));
}

/** Marks read here and, with `inSlack`, moves Slack's own read cursor too. */
export async function markReadEverywhere(channel: string, inSlack: boolean) {
  const directory = readyDirectory();
  if (directory === null) return;
  const newest = newestTs(directory, channel);
  if (newest === undefined) return;
  markRead(markKey(directory.identity.team_id, channel), newest);
  if (!inSlack) return;
  const conversation = directory.conversationsById.get(channel) ?? { id: channel };
  await markConversation(channel, newest).catch((error: unknown) => {
    noteRefusedScope(error, writeScope(conversation));
    throw error;
  });
}

export async function leaveSlackConversation(channel: string) {
  const conversation = readyDirectory()?.conversationsById.get(channel) ?? { id: channel };
  await leaveConversation(channel).catch((error: unknown) => {
    noteRefusedScope(error, writeScope(conversation));
    throw error;
  });
  updateDirectory((current) => ({
    ...current,
    conversations: current.conversations.filter((item) => item.id !== channel),
  }));
}

export async function joinSlackConversation(channel: string) {
  const joined = await joinConversation(channel).catch((error: unknown) => {
    noteRefusedScope(error, "channels:write");
    throw error;
  });
  updateDirectory((current) => ({
    ...current,
    conversations: current.conversations.some((item) => item.id === joined.id)
      ? current.conversations
      : [...current.conversations, joined],
    conversationsById: new Map(current.conversationsById).set(joined.id, joined),
  }));
}

function mentionedIn(
  matches: ReadonlyArray<SearchMatch>,
  marks: Readonly<Record<string, string>>,
  team: string,
): Set<string> {
  const ids = new Set<string>();
  for (const match of matches) {
    const id = match.channel?.id;
    if (id !== undefined && isUnread(match.ts, marks[markKey(team, id)])) ids.add(id);
  }
  return ids;
}

/** Conversations with a mention of you after their read mark, from the Mentions search. */
export function useMentionedConversations(): ReadonlySet<string> {
  const marks = useReadMarks();
  const directory = useSlackState((current) => current.directory);
  const mentions = useSlackState((current) => current.searches[MENTIONS] ?? EMPTY_SEARCH);
  if (directory.status !== "ready") return new Set();
  return mentionedIn(mentions.matches, marks, directory.directory.identity.team_id);
}

/**
 * Unread conversations; muted and hidden ones never count, like Slack's muted channels, and
 * "Just mentions" ones count only with an unread mention.
 */
export function useUnreadConversations(): ReadonlySet<string> {
  const marks = useReadMarks();
  const directory = useSlackState((current) => current.directory);
  const mentions = useSlackState((current) => current.searches[MENTIONS] ?? EMPTY_SEARCH);
  const prefs = useSlackSidebar((current) => current.prefs);
  if (directory.status !== "ready") return new Set();
  const team = directory.directory.identity.team_id;
  const quiet = new Set([...prefs.muted, ...prefs.hidden]);
  const mentionsOnly = new Set(prefs.mentionsOnly);
  const mentioned = mentionsOnly.size > 0 ? mentionedIn(mentions.matches, marks, team) : null;
  return new Set(
    directory.directory.conversations
      .filter(
        (conversation) =>
          !quiet.has(conversation.id) &&
          (!mentionsOnly.has(conversation.id) || mentioned?.has(conversation.id) === true) &&
          isUnread(
            directory.directory.latest.get(conversation.id),
            marks[markKey(team, conversation.id)],
          ),
      )
      .map((conversation) => conversation.id),
  );
}

/**
 * Closes a direct message in Slack and hides it here. If Slack refuses (an older TitleCat, or
 * a missing scope) it stays hidden in Panther and the error is rethrown for the caller to report.
 */
export async function closeSlackConversation(channel: string) {
  updateSlackSidebar({ type: "setHidden", conversation: channel, hidden: true });
  const conversation = readyDirectory()?.conversationsById.get(channel) ?? { id: channel };
  await closeConversation(channel).catch((error: unknown) => {
    noteRefusedScope(error, writeScope(conversation));
    throw error;
  });
}

export async function createSlackChannel(name: string, isPrivate: boolean) {
  const created = await createConversation(name, isPrivate).catch((error: unknown) => {
    noteRefusedScope(error, isPrivate ? "groups:write" : "channels:write");
    throw error;
  });
  updateDirectory((current) => ({
    ...current,
    conversations: [...current.conversations.filter((item) => item.id !== created.id), created],
    conversationsById: new Map(current.conversationsById).set(created.id, created),
  }));
  return created;
}

export interface ListTarget {
  readonly channel: string;
  readonly threadTs: string | null;
}

export const listKey = (target: ListTarget) =>
  target.threadTs === null ? target.channel : `${target.channel}/${target.threadTs}`;

function updateList(key: string, update: (list: ListState) => ListState) {
  setState((current) => ({
    ...current,
    lists: { ...current.lists, [key]: update(current.lists[key] ?? EMPTY_LIST) },
  }));
}

const mentionedIds = (messages: ReadonlyArray<SlackMessage>) =>
  messages.flatMap((message) => [
    ...(message.user ? [message.user] : []),
    ...(message.reply_users ?? []),
    ...[...(message.text ?? "").matchAll(/<@([UW][A-Z0-9]+)/g)].map((match) => match[1]!),
  ]);

function receive(target: ListTarget, messages: ReadonlyArray<SlackMessage>) {
  void ensureUsers(mentionedIds(messages));
  void ensureBots(messages);
  const newest = messages.at(-1);
  if (target.threadTs === null && newest !== undefined) noteLatest(target.channel, newest.ts);
}

const HISTORY_PAGE = 50;
const OLDER_PAGE = 100;
const FOCUS_PAGE_LIMIT = 10;

/**
 * Loads (or refreshes) a list. For a conversation this is the newest page, merged so older pages
 * already loaded stay; with `focusTs` it keeps paging back until that message is loaded.
 */
export async function loadList(target: ListTarget, focusTs: string | null = null) {
  const key = listKey(target);
  const existing = state.lists[key] ?? EMPTY_LIST;
  if (existing.status === "idle" || existing.status === "error") {
    updateList(key, (list) => ({ ...list, status: "loading", error: null }));
  }
  try {
    if (target.threadTs !== null) {
      const replies = await fetchReplies(target.channel, target.threadTs);
      updateList(key, (list) => ({
        ...list,
        status: "ready",
        error: null,
        messages: replies,
        hasMore: false,
      }));
      receive(target, replies);
      return;
    }
    const page = await fetchHistory(target.channel, { limit: HISTORY_PAGE });
    const newest = [...page.messages].reverse();
    updateList(key, (list) => {
      const messages = applyNewestPage(list.messages, newest, page.has_more === true);
      const keptOlder = list.messages.length > 0 && messages.length > newest.length;
      return {
        ...list,
        status: "ready",
        error: null,
        messages,
        cursor: keptOlder ? list.cursor : (page.response_metadata?.next_cursor ?? null),
        hasMore: keptOlder ? list.hasMore : page.has_more === true,
      };
    });
    receive(target, newest);
    if (focusTs !== null) await pageToFocus(target, focusTs);
  } catch (error) {
    updateList(key, (list) =>
      list.messages.length > 0 ? list : { ...list, status: "error", error: errorMessage(error) },
    );
  }
}

async function pageToFocus(target: ListTarget, focusTs: string) {
  const key = listKey(target);
  for (let page = 0; page < FOCUS_PAGE_LIMIT; page++) {
    const list = state.lists[key] ?? EMPTY_LIST;
    if (list.messages.some((message) => message.ts === focusTs)) break;
    if (!list.hasMore || list.cursor === null) break;
    await loadOlder(target);
  }
  const found = (state.lists[key] ?? EMPTY_LIST).messages.some((message) => message.ts === focusTs);
  updateList(key, (list) => ({ ...list, missingFocusTs: found ? null : focusTs }));
}

// One older-page request per list. Scrolling to the top and a jump to an old message both page
// back at once; sharing the request makes the jump wait for it instead of giving up early.
const olderInFlight = new Map<string, Promise<void>>();

export function loadOlder(target: ListTarget): Promise<void> {
  const key = listKey(target);
  const running = olderInFlight.get(key);
  if (running !== undefined) return running;
  const list = state.lists[key];
  if (list === undefined || !list.hasMore || list.cursor === null) return Promise.resolve();
  const cursor = list.cursor;
  updateList(key, (current) => ({ ...current, loadingOlder: true }));
  const request = fetchHistory(target.channel, { cursor, limit: OLDER_PAGE })
    .then(
      (page) => {
        updateList(key, (current) => ({
          ...current,
          loadingOlder: false,
          messages: mergeMessages(current.messages, page.messages),
          cursor: page.response_metadata?.next_cursor ?? null,
          hasMore: page.has_more === true,
        }));
        receive(target, page.messages);
      },
      () => updateList(key, (current) => ({ ...current, loadingOlder: false })),
    )
    .finally(() => olderInFlight.delete(key));
  olderInFlight.set(key, request);
  return request;
}

export function dismissMissingFocus(target: ListTarget) {
  updateList(listKey(target), (list) => ({ ...list, missingFocusTs: null }));
}

function patchMessage(ts: string, update: (message: SlackMessage) => SlackMessage | null) {
  setState((current) => {
    const lists: Record<string, ListState> = {};
    for (const [key, list] of Object.entries(current.lists)) {
      if (!list.messages.some((message) => message.ts === ts)) {
        lists[key] = list;
        continue;
      }
      lists[key] = {
        ...list,
        messages: list.messages.flatMap((message) => {
          if (message.ts !== ts) return [message];
          const next = update(message);
          return next === null ? [] : [next];
        }),
      };
    }
    return { ...current, lists };
  });
}

async function deliver(target: ListTarget, pending: PendingMessage) {
  const key = listKey(target);
  try {
    if (pending.uploads.length > 0) {
      await shareUploads({
        files: pending.uploads,
        channel: target.channel,
        ...(target.threadTs ? { threadTs: target.threadTs } : {}),
        ...(pending.blocks && pending.text ? { blocks: pending.blocks } : {}),
      });
      updateList(key, (list) => ({
        ...list,
        pending: list.pending.filter((item) => item.id !== pending.id),
      }));
      await loadList(target);
      return;
    }
    if (pending.file !== null) {
      await uploadFile({
        file: pending.file,
        channel: target.channel,
        ...(target.threadTs ? { threadTs: target.threadTs } : {}),
        ...(pending.text ? { comment: pending.text } : {}),
      });
      updateList(key, (list) => ({
        ...list,
        pending: list.pending.filter((item) => item.id !== pending.id),
      }));
      await loadList(target);
      return;
    }
    const message = await postMessage({
      channel: target.channel,
      text: pending.text,
      ...(pending.blocks ? { blocks: pending.blocks } : {}),
      ...(target.threadTs ? { threadTs: target.threadTs, broadcast: pending.broadcast } : {}),
    });
    updateList(key, (list) => ({
      ...list,
      pending: list.pending.filter((item) => item.id !== pending.id),
      messages: mergeMessages(list.messages, [message]),
    }));
    if (target.threadTs === null) {
      noteLatest(target.channel, message.ts);
      markConversationRead(target.channel);
    } else if (pending.broadcast) {
      void loadList({ channel: target.channel, threadTs: null });
    }
  } catch (error) {
    updateList(key, (list) => ({
      ...list,
      pending: list.pending.map((item) =>
        item.id === pending.id ? { ...item, status: "failed", error: errorMessage(error) } : item,
      ),
    }));
  }
}

let pendingSequence = 0;

/** Sends with an optimistic row; a failed send stays in place with Retry and Discard. */
export function sendMessage(
  target: ListTarget,
  input: {
    readonly text: string;
    readonly blocks?: ReadonlyArray<RichTextBlock>;
    readonly broadcast?: boolean;
    readonly file?: File;
    readonly uploads?: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  },
) {
  const pending: PendingMessage = {
    id: `pending-${++pendingSequence}`,
    text: input.text,
    blocks: input.blocks ?? null,
    broadcast: input.broadcast === true,
    file: input.file ?? null,
    uploads: input.uploads ?? [],
    status: "sending",
    error: null,
  };
  updateList(listKey(target), (list) => ({ ...list, pending: [...list.pending, pending] }));
  void deliver(target, pending);
}

export function retrySend(target: ListTarget, id: string) {
  const key = listKey(target);
  const pending = state.lists[key]?.pending.find((item) => item.id === id);
  if (pending === undefined) return;
  const retried: PendingMessage = { ...pending, status: "sending", error: null };
  updateList(key, (list) => ({
    ...list,
    pending: list.pending.map((item) => (item.id === id ? retried : item)),
  }));
  void deliver(target, retried);
}

export function discardSend(target: ListTarget, id: string) {
  updateList(listKey(target), (list) => ({
    ...list,
    pending: list.pending.filter((item) => item.id !== id),
  }));
}

export async function toggleReaction(channel: string, ts: string, name: string) {
  const directory = readyDirectory();
  if (directory === null) return;
  const me = directory.identity.user_id;
  let on = true;
  patchMessage(ts, (message) => {
    const reactions = message.reactions ?? [];
    const existing = reactions.find((reaction) => reaction.name === name);
    on = !existing?.users.includes(me);
    const next = existing
      ? reactions
          .map((reaction) =>
            reaction.name !== name
              ? reaction
              : on
                ? { ...reaction, count: reaction.count + 1, users: [...reaction.users, me] }
                : {
                    ...reaction,
                    count: reaction.count - 1,
                    users: reaction.users.filter((user) => user !== me),
                  },
          )
          .filter((reaction) => reaction.count > 0)
      : [...reactions, { name, count: 1, users: [me] }];
    return { ...message, reactions: next };
  });
  try {
    await setReaction(channel, ts, name, on);
  } catch (error) {
    void loadList({ channel, threadTs: null });
    throw error;
  }
}

export async function editMessage(
  channel: string,
  ts: string,
  text: string,
  blocks?: ReadonlyArray<RichTextBlock>,
) {
  await updateMessage(channel, ts, text, blocks);
  patchMessage(ts, (message) => ({
    ...message,
    text,
    blocks: blocks ?? [],
    edited: { user: message.user ?? "", ts: String(Date.now() / 1000) },
  }));
}

export async function removeMessage(channel: string, ts: string) {
  await deleteMessage(channel, ts);
  patchMessage(ts, () => null);
}

function updateSearch(key: string, update: (search: SearchState) => SearchState) {
  setState((current) => ({
    ...current,
    searches: { ...current.searches, [key]: update(current.searches[key] ?? EMPTY_SEARCH) },
  }));
}

export async function runSearch(key: string, query: string) {
  updateSearch(key, (search) => ({
    ...search,
    query,
    status: search.query === query && search.status === "ready" ? "ready" : "loading",
    error: null,
  }));
  try {
    const result = await searchMessages(query, { count: 50 });
    updateSearch(key, (search) =>
      search.query === query ? { ...search, status: "ready", matches: result.matches } : search,
    );
    void ensureUsers(result.matches.flatMap((match) => (match.user ? [match.user] : [])));
  } catch (error) {
    updateSearch(key, (search) =>
      search.query === query ? { ...search, status: "error", error: errorMessage(error) } : search,
    );
  }
}

/** Shared query key, so the page and its sidebar nav read one connections request. */
export const SLACK_CONNECTIONS = "slack-connections";

export const MENTIONS = "mentions";
export const THREADS = "threads";
export const SEARCH = "search";
export const SENT = "sent";

export async function loadMentions() {
  const directory = readyDirectory();
  if (directory === null) return;
  await runSearch(MENTIONS, `<@${directory.identity.user_id}>`);
  const newest = state.searches[MENTIONS]?.matches[0]?.ts;
  if (newest !== undefined) seedMarks({ [markKey(directory.identity.team_id, MENTIONS)]: newest });
}

export function markMentionsSeen(ts: string) {
  const directory = readyDirectory();
  if (directory !== null) markRead(markKey(directory.identity.team_id, MENTIONS), ts);
}

export function useUnreadMentionCount(): number {
  const marks = useReadMarks();
  const directory = useSlackState((current) => current.directory);
  const mentions = useSlackState((current) => current.searches[MENTIONS] ?? EMPTY_SEARCH);
  if (directory.status !== "ready") return 0;
  const seen = marks[markKey(directory.directory.identity.team_id, MENTIONS)];
  return mentions.matches.filter((match) => isUnread(match.ts, seen)).length;
}

/** Best effort: Slack has no "threads you're in" API for user tokens, so this searches your replies. */
export function loadThreads() {
  const directory = readyDirectory();
  if (directory === null) return Promise.resolve();
  return runSearch(THREADS, `from:<@${directory.identity.user_id}> is:thread`);
}

export function loadSent() {
  return runSearch(SENT, "from:me");
}
