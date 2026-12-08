import { useSyncExternalStore } from "react";

import { cacheReady, readCache, writeCache } from "../persistedCache";
import { isTitlecatSignedIn, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { mapLimit } from "../mapLimit";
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
  type SearchSort,
  type SlackBot,
  type SlackConversation,
  type SlackIdentity,
  type SlackMessage,
  type SlackProfile,
  type SlackUser,
} from "./slackApi";
import { recordEmojiUse } from "./slackComposerPrefs";
import type { RichTextBlock } from "./slackRichTextCompose";
import {
  getReadMark,
  markKey,
  markRead,
  markUnreadFrom,
  pruneMarks,
  seedMarks,
  useReadMarks,
} from "./readState";
import {
  applyNewestPage,
  compareTs,
  isUnread,
  mergeMessages,
  tsBefore,
  tsToDate,
  unresolvedUserIds,
} from "./slackLogic";
import { syncSlackSidebar, updateSlackSidebar, useSlackSidebar } from "./slackSidebarStore";
import { errorMessage } from "../errorMessage";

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
  /** Conversations whose history was checked and held no messages, unlike those not yet checked. */
  readonly empty: ReadonlySet<string>;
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
  readonly hasMore: boolean;
  readonly loadingOlder: boolean;
  /** A jump to a date loaded older history that stops short of the newest messages. */
  readonly hasNewer: boolean;
  /** The last jump; the stream reopens at `ts` (null: the newest) when `id` changes. */
  readonly jump: { readonly id: number; readonly ts: string | null } | null;
  readonly pending: ReadonlyArray<PendingMessage>;
  /** A jump target that wasn't within the history this view pages through. */
  readonly missingFocusTs: string | null;
}

export interface SearchState {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly error: string | null;
  readonly query: string;
  readonly sort: SearchSort;
  readonly matches: ReadonlyArray<SearchMatch>;
  /** Every match Slack found, beyond the pages loaded. */
  readonly total: number;
  readonly page: number;
  readonly pages: number;
  readonly loadingMore: boolean;
  readonly moreError: string | null;
}

interface SlackState {
  readonly directory: DirectoryState;
  readonly lists: Readonly<Record<string, ListState>>;
  readonly searches: Readonly<Record<string, SearchState>>;
  /** Each conversation's newest message from the unread checks, for Activity's DMs and @channel. */
  readonly latestMessages: Readonly<Record<string, SlackMessage>>;
  /** Scopes Slack refused at call time, beyond what TitleCat reports missing. */
  readonly refusedScopes: ReadonlyArray<string>;
}

export const EMPTY_LIST: ListState = {
  status: "idle",
  error: null,
  messages: [],
  hasMore: false,
  loadingOlder: false,
  hasNewer: false,
  jump: null,
  pending: [],
  missingFocusTs: null,
};

export const EMPTY_SEARCH: SearchState = {
  status: "idle",
  error: null,
  query: "",
  sort: "timestamp",
  matches: [],
  total: 0,
  page: 0,
  pages: 0,
  loadingMore: false,
  moreError: null,
};

const INITIAL_STATE: SlackState = {
  directory: { status: "idle" },
  lists: {},
  searches: {},
  latestMessages: {},
  refusedScopes: [],
};
let state = INITIAL_STATE;
const listeners = new Set<() => void>();

function setState(next: (current: SlackState) => SlackState) {
  // A response that lands after sign-out belongs to a session that has ended.
  if (!isTitlecatSignedIn()) return;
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

/** Slack was never connected, or its grant lapsed and needs connecting again. */
const needsSlackConnection = (error: unknown) => {
  const code = titlecatErrorCode(error);
  return code === "not_connected" || code === "reconnect_required";
};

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

// The conversation list, identity and newest-message times persist so the unread dot works from
// launch without a Slack visit; the people list is saved after each visit so the page opens at once.
const DIRECTORY_KEY = "slack:directory";
const USERS_KEY = "slack:users";

interface StoredDirectory {
  readonly identity: SlackIdentity;
  readonly conversations: ReadonlyArray<SlackConversation>;
  readonly latest: ReadonlyArray<readonly [string, string]>;
  readonly empty?: ReadonlyArray<string>;
}

interface StoredUsers {
  readonly team: string;
  readonly users: ReadonlyArray<SlackUser>;
}

/** Slack sends far more than Panther reads; only the typed fields are stored. */
function pick<A extends object, K extends keyof A>(value: A, keys: ReadonlyArray<K>) {
  return Object.fromEntries(
    keys.flatMap((key) => (value[key] === undefined ? [] : [[key, value[key]]])),
  ) as Pick<A, K>;
}

const CONVERSATION_FIELDS = [
  "id",
  "name",
  "is_channel",
  "is_group",
  "is_im",
  "is_mpim",
  "is_private",
  "is_archived",
  "user",
  "topic",
  "purpose",
  "num_members",
  "created",
  "creator",
] as const satisfies ReadonlyArray<keyof SlackConversation>;

const USER_FIELDS = [
  "id",
  "name",
  "deleted",
  "is_bot",
  "is_app_user",
  "real_name",
  "tz",
] as const satisfies ReadonlyArray<keyof SlackUser>;

const PROFILE_FIELDS = [
  "display_name",
  "real_name",
  "title",
  "pronouns",
  "email",
  "phone",
  "is_custom_image",
  "image_48",
  "image_72",
  "image_192",
  "image_512",
  "status_emoji",
  "status_text",
  "status_expiration",
  "bot_id",
  "api_app_id",
] as const satisfies ReadonlyArray<keyof SlackProfile>;

function persistDirectory(withUsers: boolean) {
  const directory = readyDirectory();
  if (directory === null) return;
  writeCache(DIRECTORY_KEY, {
    identity: directory.identity,
    conversations: directory.conversations.map((conversation) =>
      pick(conversation, CONVERSATION_FIELDS),
    ),
    latest: [...directory.latest],
    empty: [...directory.empty],
  } satisfies StoredDirectory);
  if (!withUsers) return;
  writeCache(USERS_KEY, {
    team: directory.identity.team_id,
    users: [...directory.users.values()].map((user) => ({
      ...pick(user, USER_FIELDS),
      ...(user.profile ? { profile: pick(user.profile, PROFILE_FIELDS) } : {}),
    })),
  } satisfies StoredUsers);
}

function buildDirectory(
  identity: SlackIdentity,
  users: ReadonlyMap<string, SlackUser>,
  conversations: ReadonlyArray<SlackConversation>,
  previous: SlackDirectory | null,
): SlackDirectory {
  const visible = conversations.filter((conversation) =>
    isVisibleConversation(conversation, users),
  );
  const sameAccount =
    previous?.identity.team_id === identity.team_id &&
    previous.identity.user_id === identity.user_id;
  return {
    identity,
    users,
    bots: sameAccount ? previous.bots : new Map(),
    conversations: visible,
    conversationsById: new Map(visible.map((conversation) => [conversation.id, conversation])),
    latest: sameAccount ? previous.latest : new Map(),
    empty: sameAccount ? previous.empty : new Set(),
  };
}

function setDirectory(directory: SlackDirectory) {
  setState((current) => ({ ...current, directory: { status: "ready", directory } }));
}

void cacheReady.then(() => {
  const stored = readCache<StoredDirectory>(DIRECTORY_KEY);
  if (stored === undefined || state.directory.status !== "idle") return;
  const people = readCache<StoredUsers>(USERS_KEY);
  const users = new Map(
    people?.team === stored.identity.team_id ? people.users.map((user) => [user.id, user]) : [],
  );
  const directory = buildDirectory(stored.identity, users, stored.conversations, null);
  setDirectory({ ...directory, latest: new Map(stored.latest), empty: new Set(stored.empty) });
});

const CONVERSATION_ID = /^[CDG][A-Z0-9]+$/;
const THREAD_MARK_DAYS = 30;

/**
 * Read marks are kept for this workspace's conversations you're in, and thread marks for their
 * threads read in the last month; other marks (Mentions) stay.
 */
function pruneReadMarks(directory: SlackDirectory) {
  const team = directory.identity.team_id;
  const cutoff = Date.now() - THREAD_MARK_DAYS * 86_400_000;
  pruneMarks((key, ts) => {
    const separator = key.indexOf(":");
    if (key.slice(0, separator) !== team) return false;
    const id = key.slice(separator + 1);
    const [channel = "", thread] = id.split("/");
    if (!CONVERSATION_ID.test(channel)) return true;
    if (!directory.conversationsById.has(channel)) return false;
    return thread === undefined || tsToDate(ts).getTime() > cutoff;
  });
}

let refreshTick = 0;
// Each refresh checks a small rotating batch so unread markers never burst through the admin
// server's per-employee rate limit; conversations not yet checked go first.
const LATEST_BATCH = 12;
let latestCursor = 0;
// Checks that failed this session rotate with the rest instead of leading every batch.
const failedLatest = new Set<string>();

/**
 * Newest-message timestamps for the sidebar's unread markers; quiet and empty conversations
 * refresh less often.
 */
async function refreshLatest(directory: SlackDirectory, everything: boolean) {
  const quietCutoff = Date.now() - 14 * 86_400_000;
  const eligible = directory.conversations.filter((conversation) => {
    if (everything) return true;
    const latest = directory.latest.get(conversation.id);
    if (latest === undefined) return !directory.empty.has(conversation.id);
    return tsToDate(latest).getTime() > quietCutoff;
  });
  const isUnchecked = ({ id }: SlackConversation) =>
    !directory.latest.has(id) && !directory.empty.has(id) && !failedLatest.has(id);
  const unchecked = eligible.filter(isUnchecked);
  const checked = eligible.filter((conversation) => !isUnchecked(conversation));
  const rotated =
    checked.length === 0
      ? []
      : [
          ...checked.slice(latestCursor % checked.length),
          ...checked.slice(0, latestCursor % checked.length),
        ];
  const due = [...unchecked, ...rotated].slice(0, LATEST_BATCH);
  latestCursor += Math.max(0, LATEST_BATCH - unchecked.length);
  await checkLatest(
    directory.identity,
    due.map(({ id }) => id),
  );
  await followSlackReads(directory.identity.team_id);
}

/** Reads the newest message of each conversation in `ids` for its unread marker and Activity. */
async function checkLatest(
  identity: SlackIdentity,
  ids: ReadonlyArray<string>,
  /** After a live notice Slack's history can lag the event, so only a newer message counts. */
  forwardOnly = false,
) {
  // null: the history is empty; undefined: the check failed.
  const results = await mapLimit(ids, 3, async (id) => ({
    id,
    message: await fetchLatestMessage(id).then(
      (message) => message ?? null,
      () => undefined,
    ),
  }));
  const known = readyDirectory()?.latest;
  const found = results.flatMap(({ id, message }) => {
    if (!message) return [];
    const current = known?.get(id);
    return forwardOnly && current !== undefined && compareTs(current, message.ts) > 0
      ? []
      : [{ id, message }];
  });
  if (found.length > 0) {
    setState((current) => ({
      ...current,
      latestMessages: {
        ...current.latestMessages,
        ...Object.fromEntries(found.map(({ id, message }) => [id, message])),
      },
    }));
  }
  for (const { id, message } of results) {
    if (message === undefined) failedLatest.add(id);
    else failedLatest.delete(id);
  }
  updateDirectory((current) => {
    const empty = new Set(current.empty);
    for (const { id, message } of results) {
      if (message === null) empty.add(id);
      else if (message !== undefined) empty.delete(id);
    }
    return {
      ...current,
      latest: new Map([
        ...current.latest,
        ...found.map(({ id, message }) => [id, message.ts] as const),
      ]),
      empty,
    };
  });
  persistDirectory(false);
  const team = identity.team_id;
  seedMarks(Object.fromEntries(found.map(({ id, message }) => [markKey(team, id), message.ts])));
  // What you sent from Slack's own apps is read by definition.
  for (const { id, message } of found) {
    if (message.user === identity.user_id) markRead(markKey(team, id), message.ts);
  }
}

// Few conversations are unread at once, and only those need Slack's read point.
const SLACK_READS_BATCH = 10;

/** Moves local read marks up to where Slack's own apps have read, for unread conversations. */
async function followSlackReads(team: string) {
  const current = readyDirectory();
  if (current === null) return;
  const unread = current.conversations
    .filter((conversation) =>
      isUnread(current.latest.get(conversation.id), getReadMark(markKey(team, conversation.id))),
    )
    .slice(0, SLACK_READS_BATCH);
  await mapLimit(unread, 3, async ({ id }) => {
    const key = markKey(team, id);
    const before = getReadMark(key);
    const lastRead = (await fetchConversation(id).catch(() => null))?.last_read;
    // A mark moved meanwhile (such as Mark unread) may postdate this answer from Slack.
    if (getReadMark(key) !== before) return;
    if (lastRead !== undefined && Number(lastRead) > 0) markRead(key, lastRead);
  });
}

// Set once the full directory (with everyone's names) has been requested this session.
let fullLoadStarted = false;
let directoryRequest: Promise<void> | null = null;

/** Loads identity, people and conversations; a cached directory stays on screen meanwhile. */
export function loadDirectory() {
  fullLoadStarted = true;
  directoryRequest ??= loadFullDirectory().finally(() => {
    directoryRequest = null;
  });
  return directoryRequest;
}

/** Loads the full directory once per session, when the Slack page first shows. */
export function ensureSlackDirectory() {
  const { status } = state.directory;
  if (status === "idle" || (status === "ready" && !fullLoadStarted)) void loadDirectory();
}

async function loadFullDirectory() {
  const previous = readyDirectory();
  if (previous === null) setState((current) => ({ ...current, directory: { status: "loading" } }));
  try {
    const [identity, users, conversations] = await Promise.all([
      fetchIdentity(),
      fetchUsers(),
      fetchMyConversations(),
    ]);
    const directory = buildDirectory(
      identity,
      new Map(users.map((user) => [user.id, user])),
      conversations,
      readyDirectory(),
    );
    setDirectory(directory);
    persistDirectory(true);
    pruneReadMarks(directory);
    void ensureUsers([
      ...directory.conversations.map((conversation) => conversation.user),
      ...deferredUsers,
    ]);
    deferredUsers.clear();
    void refreshLatest(directory, true);
    void loadMentions();
    void syncSlackSidebar();
  } catch (error) {
    const needsConnection = needsSlackConnection(error);
    // A cached directory with names keeps working through a failed refresh.
    if (!needsConnection && previous !== null && previous.users.size > 0) return;
    setState((current) => ({
      ...current,
      directory: { status: "error", message: errorMessage(error), needsConnection },
    }));
  }
}

const RETRY_DISCONNECTED_MS = 30 * 60_000;
let retryAt = 0;

/**
 * Without a directory yet, loads just identity and conversations: enough to tell what's unread,
 * without the people list a Slack visit loads.
 */
async function loadUnreadDirectory() {
  try {
    const [identity, conversations] = await Promise.all([fetchIdentity(), fetchMyConversations()]);
    if (readyDirectory() !== null) return;
    const directory = buildDirectory(identity, new Map(), conversations, null);
    setDirectory(directory);
    persistDirectory(false);
    pruneReadMarks(directory);
    await Promise.all([refreshLatest(directory, true), loadMentions(), syncSlackSidebar()]);
  } catch (error) {
    if (needsSlackConnection(error)) retryAt = Date.now() + RETRY_DISCONNECTED_MS;
  }
}

// Conversation membership and the synced sidebar layout change rarely; away from the Slack page
// they refresh on every fifth run.
const MEMBERSHIP_EVERY = 5;

/**
 * The background refresh behind Slack's unread markers and the switcher's dot: newest messages
 * in a small rotating batch and your mentions every run, membership on the Slack page or every
 * fifth run. Never loads message histories or the people list.
 */
export async function refreshSlackInBackground(onSlackPage: boolean) {
  await cacheReady;
  const { status } = state.directory;
  if (status === "loading" || status === "error" || directoryRequest !== null) return;
  if (status === "idle") {
    if (Date.now() >= retryAt) await loadUnreadDirectory();
    return;
  }
  const tick = refreshTick++;
  if (onSlackPage || tick % MEMBERSHIP_EVERY === 0) {
    await refreshMembership();
    void syncSlackSidebar();
  }
  const current = readyDirectory();
  if (current !== null) await refreshLatest(current, tick % 10 === 0);
  await loadMentions();
}

let membershipAt = 0;

async function refreshMembership() {
  membershipAt = Date.now();
  const conversations = await fetchMyConversations().catch(() => null);
  if (conversations === null) return;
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
  const current = readyDirectory();
  if (current !== null) pruneReadMarks(current);
}

// Lists on screen, which change notices reload; cached ones refresh when they open again.
const openLists = new Map<string, number>();

/** Marks `target` as on screen until the returned function runs. */
export function watchSlackList(target: ListTarget) {
  const key = listKey(target);
  openLists.set(key, (openLists.get(key) ?? 0) + 1);
  return () => {
    const count = (openLists.get(key) ?? 1) - 1;
    if (count > 0) openLists.set(key, count);
    else openLists.delete(key);
  };
}

const targetOf = (key: string): ListTarget => {
  const [channel = "", threadTs] = key.split("/");
  return { channel, threadTs: threadTs ?? null };
};

/** Reloads every list on screen, after notices may have been missed. */
export function reloadOpenSlackLists() {
  return Promise.all([...openLists.keys()].map((key) => loadList(targetOf(key))));
}

export interface SlackChangeNotice {
  readonly type: "message" | "message_changed" | "message_deleted" | "reaction";
  readonly ts: string;
  readonly threadTs: string | null;
  readonly user: string | null;
}

// A conversation you just joined or were messaged in first shows up through a membership check.
const MEMBERSHIP_GAP_MS = 5 * 60_000;

/**
 * Applies change notices for one conversation: new messages move its unread marker at once, one
 * history read refreshes Activity's preview, and its lists on screen reload.
 */
export async function applySlackChanges(
  channel: string,
  notices: ReadonlyArray<SlackChangeNotice>,
) {
  await cacheReady;
  let directory = readyDirectory();
  if (directory === null) return;
  if (!directory.conversationsById.has(channel) && Date.now() - membershipAt > MEMBERSHIP_GAP_MS) {
    await refreshMembership();
    directory = readyDirectory();
    if (directory === null) return;
  }
  const { identity } = directory;
  const known = directory.conversations.some((conversation) => conversation.id === channel);
  const previous = directory.latest.get(channel);
  const added = notices.filter(
    (notice) =>
      notice.type === "message" && (notice.threadTs === null || notice.threadTs === notice.ts),
  );
  const readKey = markKey(identity.team_id, channel);
  // A conversation's first notice leaves earlier messages read, as the unread checks do.
  if (previous !== undefined) seedMarks({ [readKey]: previous });
  for (const notice of added) {
    noteLatest(channel, notice.ts);
    if (notice.user === identity.user_id) markRead(readKey, notice.ts);
  }
  const preview = state.latestMessages[channel]?.ts;
  const latestChanged =
    added.length > 0 ||
    notices.some(
      (notice) =>
        (notice.type === "message_changed" || notice.type === "message_deleted") &&
        (notice.ts === previous || notice.ts === preview),
    );
  // A thread reply touches the channel's view only through the parent's reply count.
  const inChannel = notices.some(
    (notice) =>
      notice.threadTs === null ||
      notice.threadTs === notice.ts ||
      notice.type === "message" ||
      notice.type === "message_deleted",
  );
  const lists = new Set([
    ...(inChannel ? [channel] : []),
    ...notices.map((notice) => `${channel}/${notice.threadTs ?? notice.ts}`),
  ]);
  await Promise.all([
    known && latestChanged
      ? checkLatest(
          identity,
          [channel],
          !notices.some((notice) => notice.type === "message_deleted"),
        )
      : null,
    ...[...lists].filter((key) => openLists.has(key)).map((key) => loadList(targetOf(key))),
  ]);
}

const requestedUsers = new Set<string>();
// Asked for before the people list loaded; looked up once it has.
const deferredUsers = new Set<string>();

/** Fetches people users.list missed (Slack Connect guests, bots, DM partners from other teams). */
async function ensureUsers(ids: Iterable<string | undefined>) {
  const directory = readyDirectory();
  if (directory === null) return;
  if (directory.users.size === 0) {
    for (const id of ids) if (id !== undefined) deferredUsers.add(id);
    return;
  }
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

// The newest point sent to Slack per conversation, so re-renders don't repeat conversations.mark.
const sentReads = new Map<string, string>();

/** Marks a conversation read up to its newest loaded message, here and in Slack's own apps. */
export function markConversationRead(channel: string) {
  const directory = readyDirectory();
  if (directory === null) return;
  const newest = newestTs(directory, channel);
  if (newest === undefined) return;
  markRead(markKey(directory.identity.team_id, channel), newest);
  const sent = sentReads.get(channel);
  if (sent !== undefined && compareTs(sent, newest) >= 0) return;
  if (state.refusedScopes.includes(writeScopeOf(channel))) return;
  sentReads.set(channel, newest);
  void moveSlackReadForward(channel, newest).catch(() => {
    // Read here regardless; Slack catches up the next time this conversation is read.
    if (sentReads.get(channel) === newest) sentReads.delete(channel);
  });
}

/**
 * Slack's read point can sit past the newest message shown here (a thread reply, a deleted
 * message), and conversations.mark moves it either way, so only ever move it forward.
 */
async function moveSlackReadForward(channel: string, ts: string) {
  const lastRead = (await fetchConversation(channel)).last_read;
  if (lastRead !== undefined && compareTs(lastRead, ts) >= 0) return;
  await noteRefusedScope(markConversation(channel, ts), writeScopeOf(channel));
}

/** Records a scope Slack refuses for `request`, so the sidebar offers a reconnect instead. */
function noteRefusedScope<A>(request: Promise<A>, scope: string): Promise<A> {
  return request.catch((error: unknown) => {
    if (isMissingScopeError(error) && !state.refusedScopes.includes(scope)) {
      setState((current) => ({ ...current, refusedScopes: [...current.refusedScopes, scope] }));
    }
    throw error;
  });
}

const writeScopeOf = (channel: string) =>
  writeScope(readyDirectory()?.conversationsById.get(channel) ?? { id: channel });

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
  if (inSlack) await moveSlackReadForward(channel, newest);
}

/**
 * Moves Slack's read point back to just before `ts`, then the local mark once Slack agrees, so
 * followSlackReads doesn't undo it and Slack's apps show the conversation unread too.
 */
export async function markUnreadEverywhere(channel: string, ts: string) {
  const directory = readyDirectory();
  if (directory === null) return;
  await noteRefusedScope(markConversation(channel, tsBefore(ts)), writeScopeOf(channel));
  markUnreadFrom(markKey(directory.identity.team_id, channel), ts);
}

export async function leaveSlackConversation(channel: string) {
  await noteRefusedScope(leaveConversation(channel), writeScopeOf(channel));
  updateDirectory((current) => ({
    ...current,
    conversations: current.conversations.filter((item) => item.id !== channel),
  }));
}

export async function joinSlackConversation(channel: string) {
  const joined = await noteRefusedScope(joinConversation(channel), "channels:write");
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
  await noteRefusedScope(closeConversation(channel), writeScopeOf(channel));
}

export async function createSlackChannel(name: string, isPrivate: boolean) {
  const created = await noteRefusedScope(
    createConversation(name, isPrivate),
    isPrivate ? "groups:write" : "channels:write",
  );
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

// Histories stay in memory for quick returns, up to this many; the least recently loaded go first.
const KEPT_LISTS = 150;
const listsByUse = new Set<string>();

function touchList(key: string) {
  listsByUse.delete(key);
  listsByUse.add(key);
  if (listsByUse.size <= KEPT_LISTS) return;
  const dropped = [...listsByUse]
    .slice(0, listsByUse.size - KEPT_LISTS)
    .filter((old) => (state.lists[old]?.pending.length ?? 0) === 0);
  if (dropped.length === 0) return;
  for (const old of dropped) listsByUse.delete(old);
  setState((current) => ({
    ...current,
    lists: Object.fromEntries(
      Object.entries(current.lists).filter(([old]) => !dropped.includes(old)),
    ),
  }));
}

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
  touchList(key);
  const existing = state.lists[key] ?? EMPTY_LIST;
  // A jumped-to stretch of history keeps its place; it catches up by paging forward.
  const keepsJump =
    existing.hasNewer &&
    (focusTs === null || existing.messages.some((message) => message.ts === focusTs));
  if (keepsJump) return;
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
      if (list.hasNewer && focusTs === null) return list;
      const current = list.hasNewer ? [] : list.messages;
      const messages = applyNewestPage(current, newest, page.has_more === true);
      const keptOlder = current.length > 0 && messages.length > newest.length;
      return {
        ...list,
        status: "ready",
        error: null,
        messages,
        hasMore: keptOlder ? list.hasMore : page.has_more === true,
        hasNewer: false,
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
    if (!list.hasMore) break;
    await loadOlder(target);
  }
  const found = (state.lists[key] ?? EMPTY_LIST).messages.some((message) => message.ts === focusTs);
  updateList(key, (list) => ({ ...list, missingFocusTs: found ? null : focusTs }));
}

// One request per list and direction. Scrolling to the top and a jump to an old message both page
// back at once; sharing the request makes the jump wait for it instead of giving up early.
const olderInFlight = new Map<string, Promise<void>>();
const newerInFlight = new Map<string, Promise<void>>();

/** Pages from the loaded edge, so a jump's window and the newest page page back the same way. */
function loadBeside(target: ListTarget, direction: "older" | "newer"): Promise<void> {
  const key = listKey(target);
  const inFlight = direction === "older" ? olderInFlight : newerInFlight;
  const running = inFlight.get(key);
  if (running !== undefined) return running;
  const list = state.lists[key];
  const more = direction === "older" ? list?.hasMore : list?.hasNewer;
  const edge = direction === "older" ? list?.messages[0]?.ts : list?.messages.at(-1)?.ts;
  if (!more || edge === undefined) return Promise.resolve();
  const older = direction === "older";
  if (older) updateList(key, (current) => ({ ...current, loadingOlder: true }));
  const range = older ? { latest: edge } : { oldest: edge };
  const request = fetchHistory(target.channel, { ...range, limit: OLDER_PAGE })
    .then(
      (page) => {
        updateList(key, (current) => {
          const settled = older ? { ...current, loadingOlder: false } : current;
          // A jump replaced the history meanwhile; this page belongs to the old one.
          const currentEdge = older ? current.messages[0]?.ts : current.messages.at(-1)?.ts;
          if (currentEdge !== edge) return settled;
          const more = page.has_more === true;
          return {
            ...settled,
            messages: mergeMessages(current.messages, page.messages),
            ...(older ? { hasMore: more } : { hasNewer: more }),
          };
        });
        receive(target, page.messages);
      },
      () => {
        if (older) updateList(key, (current) => ({ ...current, loadingOlder: false }));
      },
    )
    .finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}

export const loadOlder = (target: ListTarget) => loadBeside(target, "older");

export const loadNewer = (target: ListTarget) => loadBeside(target, "newer");

let jumpSequence = 0;
// Messages loaded before a jumped-to time, for context above it.
const JUMP_CONTEXT = 20;

/**
 * Jumps a conversation to the first message at or after `oldest` (Slack ts; "0" is the very
 * beginning). History already loaded is reused; otherwise the page around that time replaces it.
 */
export async function jumpToTime(target: ListTarget, oldest: string) {
  const key = listKey(target);
  const list = state.lists[key] ?? EMPTY_LIST;
  const first = list.messages[0];
  const found = list.messages.find((message) => compareTs(message.ts, oldest) >= 0);
  const loaded =
    first !== undefined &&
    (compareTs(first.ts, oldest) <= 0 || !list.hasMore) &&
    (found !== undefined || !list.hasNewer);
  if (loaded) {
    updateList(key, (current) => ({
      ...current,
      jump: { id: ++jumpSequence, ts: found?.ts ?? null },
    }));
    return;
  }
  const [before, after] = await Promise.all([
    oldest === "0" ? null : fetchHistory(target.channel, { latest: oldest, limit: JUMP_CONTEXT }),
    fetchHistory(target.channel, { oldest, limit: HISTORY_PAGE }),
  ]);
  const messages = mergeMessages(before?.messages ?? [], after.messages);
  updateList(key, (current) => ({
    ...current,
    status: "ready",
    error: null,
    messages,
    hasMore: before?.has_more === true,
    hasNewer: after.has_more === true,
    missingFocusTs: null,
    jump: { id: ++jumpSequence, ts: after.messages.at(-1)?.ts ?? null },
  }));
  receive(target, messages);
}

/** Leaves a jumped-to window for the newest messages. */
export async function showLatest(target: ListTarget) {
  const key = listKey(target);
  const page = await fetchHistory(target.channel, { limit: HISTORY_PAGE });
  const messages = [...page.messages].reverse();
  updateList(key, (current) => ({
    ...current,
    status: "ready",
    error: null,
    messages,
    hasMore: page.has_more === true,
    hasNewer: false,
    jump: { id: ++jumpSequence, ts: null },
  }));
  receive(target, messages);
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
    // Sending from older history returns to the newest messages, like Slack.
    if (state.lists[key]?.hasNewer) await showLatest(target).catch(() => undefined);
    if (pending.uploads.length > 0 || pending.file !== null) {
      const thread = target.threadTs ? { threadTs: target.threadTs } : {};
      if (pending.uploads.length > 0) {
        await shareUploads({
          files: pending.uploads,
          channel: target.channel,
          ...thread,
          ...(pending.blocks && pending.text ? { blocks: pending.blocks } : {}),
        });
      } else if (pending.file !== null) {
        await uploadFile({
          file: pending.file,
          channel: target.channel,
          ...thread,
          ...(pending.text ? { comment: pending.text } : {}),
        });
      }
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
  if (on) recordEmojiUse(name);
  try {
    await setReaction(channel, ts, name, on);
  } catch (error) {
    void loadList({ channel, threadTs: null });
    throw error;
  }
}

export async function editMessage(channel: string, ts: string, text: string) {
  await updateMessage(channel, ts, text);
  patchMessage(ts, (message) => ({
    ...message,
    text,
    blocks: [],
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

const SEARCH_PAGE = 50;

const authorIds = (matches: ReadonlyArray<SearchMatch>) =>
  matches.flatMap((match) => (match.user ? [match.user] : []));

/** Runs a search from its first page; without `sort`, keeps the search's current order. */
export async function runSearch(key: string, query: string, sort?: SearchSort) {
  const previous = state.searches[key];
  const order = sort ?? previous?.sort ?? (key === SEARCH ? "score" : "timestamp");
  const current = (search: SearchState) => search.query === query && search.sort === order;
  updateSearch(key, (search) => ({
    ...search,
    query,
    sort: order,
    status: current(search) && search.status === "ready" ? "ready" : "loading",
    error: null,
  }));
  try {
    const result = await searchMessages(query, { count: SEARCH_PAGE, sort: order });
    updateSearch(key, (search) =>
      current(search)
        ? {
            ...search,
            status: "ready",
            matches: result.matches,
            total: result.total ?? result.matches.length,
            page: 1,
            pages: result.paging?.pages ?? 1,
            loadingMore: false,
            moreError: null,
          }
        : search,
    );
    void ensureUsers(authorIds(result.matches));
  } catch (error) {
    updateSearch(key, (search) =>
      current(search) ? { ...search, status: "error", error: errorMessage(error) } : search,
    );
  }
}

/** The next page of a search, one request at a time to stay under the per-employee rate limit. */
export async function loadMoreSearch(key: string) {
  const search = state.searches[key];
  if (search?.status !== "ready" || search.loadingMore || search.page >= search.pages) return;
  const { query, sort, page } = search;
  const current = (next: SearchState) =>
    next.query === query && next.sort === sort && next.page === page;
  updateSearch(key, (next) =>
    current(next) ? { ...next, loadingMore: true, moreError: null } : next,
  );
  try {
    const result = await searchMessages(query, { count: SEARCH_PAGE, page: page + 1, sort });
    updateSearch(key, (next) => {
      if (!current(next)) return next;
      // New messages shift Slack's pages, so a page can repeat the end of the last one.
      const seen = new Set(next.matches.map((match) => `${match.channel?.id}-${match.ts}`));
      const added = result.matches.filter((match) => !seen.has(`${match.channel?.id}-${match.ts}`));
      return {
        ...next,
        matches: [...next.matches, ...added],
        total: result.total ?? next.total,
        page: page + 1,
        pages: result.paging?.pages ?? next.pages,
        loadingMore: false,
      };
    });
    void ensureUsers(authorIds(result.matches));
  } catch (error) {
    updateSearch(key, (next) =>
      current(next) ? { ...next, loadingMore: false, moreError: errorMessage(error) } : next,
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

/** Whether Slack's sidebar would show anything unread: a conversation or a mention. */
export function useSlackUnread() {
  const conversations = useUnreadConversations();
  const mentions = useUnreadMentionCount();
  return conversations.size > 0 || mentions > 0;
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

onTitlecatSessionReset(() => {
  state = INITIAL_STATE;
  fullLoadStarted = false;
  directoryRequest = null;
  retryAt = 0;
  membershipAt = 0;
  refreshTick = 0;
  latestCursor = 0;
  for (const seen of [
    failedLatest,
    requestedUsers,
    deferredUsers,
    requestedBots,
    requestedConversations,
    listsByUse,
  ]) {
    seen.clear();
  }
  sentReads.clear();
  olderInFlight.clear();
  newerInFlight.clear();
  for (const listener of listeners) listener();
});
