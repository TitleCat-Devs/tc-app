import { useSyncExternalStore } from "react";

import { errorMessage } from "../errorMessage";
import { mapLimit } from "../mapLimit";
import { cacheReady, readCache, writeCache } from "../persistedCache";
import { isTitlecatSignedIn, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import {
  employeeStorageKey,
  onTitlecatSessionReset,
  readEmployeeItem,
  subscribeTitlecatEmployee,
  writeEmployeeItem,
} from "../titlecat/titlecatSession";
import {
  fetchBot,
  fetchConversation,
  fetchIdentity,
  fetchLatestMessage,
  fetchMyConversations,
  fetchUser,
  fetchUsers,
  type SlackBot,
  type SlackConversation,
  type SlackIdentity,
  type SlackMessage,
  type SlackProfile,
  type SlackUser,
} from "./slackApi";
import { compareTs, isUnread, seedReadMarks, tsToDate, unresolvedUserIds } from "./slackLogic";

// Lean Slack directory + unread tracker kept for Home unreads, WorkspaceNav's unread dot,
// Command Palette channel jumping, and resolving names/channels for Slack WorkObjects.

export interface SlackDirectory {
  readonly identity: SlackIdentity;
  readonly users: ReadonlyMap<string, SlackUser>;
  readonly bots: ReadonlyMap<string, SlackBot>;
  readonly conversations: ReadonlyArray<SlackConversation>;
  readonly conversationsById: ReadonlyMap<string, SlackConversation>;
  readonly latest: ReadonlyMap<string, string>;
  readonly empty: ReadonlySet<string>;
}

export type DirectoryState =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "error"; readonly message: string; readonly needsConnection: boolean }
  | { readonly status: "ready"; readonly directory: SlackDirectory };

interface SlackState {
  readonly directory: DirectoryState;
}

const INITIAL_STATE: SlackState = {
  directory: { status: "idle" },
};

let state = INITIAL_STATE;
const listeners = new Set<() => void>();

function setState(next: (current: SlackState) => SlackState) {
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

export function readSlackDirectory(): SlackDirectory | null {
  return state.directory.status === "ready" ? state.directory.directory : null;
}

// Local last-read timestamps per employee, keyed by `${teamId}:${channelId}` and kept in step with
// Slack's `conversations.info` `last_read`.
const READ_MARKS_KEY = "panther:slack:read-marks";
type ReadMarks = Readonly<Record<string, string>>;

const readMarkListeners = new Set<() => void>();
let cachedMarks: { readonly raw: string | null; readonly marks: ReadMarks } | null = null;

function readMarks(): ReadMarks {
  const raw = readEmployeeItem(READ_MARKS_KEY);
  if (cachedMarks?.raw === raw) return cachedMarks.marks;
  let marks: ReadMarks = {};
  try {
    marks = raw === null ? {} : (JSON.parse(raw) as ReadMarks);
  } catch {
    marks = {};
  }
  cachedMarks = { raw, marks };
  return marks;
}

function writeMarks(next: ReadMarks) {
  const raw = JSON.stringify(next);
  writeEmployeeItem(READ_MARKS_KEY, raw);
  cachedMarks = { raw, marks: next };
  for (const listener of readMarkListeners) listener();
}

function subscribeReadMarks(listener: () => void) {
  readMarkListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key === employeeStorageKey(READ_MARKS_KEY)) listener();
  };
  window.addEventListener("storage", onStorage);
  const unsubscribeEmployee = subscribeTitlecatEmployee(listener);
  return () => {
    readMarkListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    unsubscribeEmployee();
  };
}

const markKey = (teamId: string, conversationId: string) => `${teamId}:${conversationId}`;

function useReadMarks(): ReadMarks {
  return useSyncExternalStore(subscribeReadMarks, readMarks, readMarks);
}

function getReadMark(key: string): string | undefined {
  return readMarks()[key];
}

function markRead(key: string, ts: string) {
  const marks = readMarks();
  const current = marks[key];
  if (current !== undefined && compareTs(current, ts) >= 0) return;
  writeMarks({ ...marks, [key]: ts });
}

function seedMarks(entries: Readonly<Record<string, string>>) {
  const marks = readMarks();
  const seeded = seedReadMarks(new Map(Object.entries(entries)), marks);
  if (Object.keys(seeded).length === 0) return;
  writeMarks({ ...marks, ...seeded });
}

function pruneMarks(keep: (key: string, ts: string) => boolean) {
  const marks = readMarks();
  const kept = Object.entries(marks).filter(([key, ts]) => keep(key, ts));
  if (kept.length < Object.keys(marks).length) writeMarks(Object.fromEntries(kept));
}

const needsSlackConnection = (error: unknown) => {
  const code = titlecatErrorCode(error);
  return code === "not_connected" || code === "reconnect_required";
};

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
] as const satisfies ReadonlyArray<keyof SlackConversation>;

const USER_FIELDS = [
  "id",
  "name",
  "deleted",
  "is_bot",
  "is_app_user",
  "real_name",
] as const satisfies ReadonlyArray<keyof SlackUser>;

const PROFILE_FIELDS = [
  "display_name",
  "real_name",
  "email",
  "is_custom_image",
  "image_48",
  "image_72",
] as const satisfies ReadonlyArray<keyof SlackProfile>;

function persistDirectory(withUsers: boolean) {
  const directory = readSlackDirectory();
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

function pruneReadMarks(directory: SlackDirectory) {
  const team = directory.identity.team_id;
  pruneMarks((key) => {
    const separator = key.indexOf(":");
    if (key.slice(0, separator) !== team) return false;
    const channel = key.slice(separator + 1);
    return !CONVERSATION_ID.test(channel) || directory.conversationsById.has(channel);
  });
}

let refreshTick = 0;
const LATEST_BATCH = 12;
let latestCursor = 0;
const failedLatest = new Set<string>();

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

async function checkLatest(
  identity: SlackIdentity,
  ids: ReadonlyArray<string>,
  forwardOnly = false,
) {
  const results = await mapLimit(ids, 3, async (id) => ({
    id,
    message: await fetchLatestMessage(id).then(
      (message) => message ?? null,
      () => undefined,
    ),
  }));
  const known = readSlackDirectory()?.latest;
  const found = results.flatMap(({ id, message }) => {
    if (!message) return [];
    const current = known?.get(id);
    return forwardOnly && current !== undefined && compareTs(current, message.ts) > 0
      ? []
      : [{ id, message }];
  });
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
  for (const { id, message } of found) {
    if (message.user === identity.user_id) markRead(markKey(team, id), message.ts);
  }
}

const SLACK_READS_BATCH = 10;

async function followSlackReads(team: string) {
  const current = readSlackDirectory();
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
    if (getReadMark(key) !== before) return;
    if (lastRead !== undefined && Number(lastRead) > 0) markRead(key, lastRead);
  });
}

let fullLoadStarted = false;
let directoryRequest: Promise<void> | null = null;

/** Loads identity, people and conversations; a cached directory stays available meanwhile. */
function loadDirectory() {
  fullLoadStarted = true;
  directoryRequest ??= loadFullDirectory().finally(() => {
    directoryRequest = null;
  });
  return directoryRequest;
}

/** Loads the full directory once per session when the Slack page mounts. */
export function ensureSlackDirectory() {
  const { status } = state.directory;
  if (status === "idle" || (status === "ready" && !fullLoadStarted)) void loadDirectory();
}

async function loadFullDirectory() {
  const previous = readSlackDirectory();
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
      readSlackDirectory(),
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
  } catch (error) {
    const needsConnection = needsSlackConnection(error);
    if (!needsConnection && previous !== null && previous.users.size > 0) return;
    setState((current) => ({
      ...current,
      directory: { status: "error", message: errorMessage(error), needsConnection },
    }));
  }
}

const RETRY_DISCONNECTED_MS = 30 * 60_000;
let retryAt = 0;

async function loadUnreadDirectory() {
  try {
    const [identity, conversations] = await Promise.all([fetchIdentity(), fetchMyConversations()]);
    if (readSlackDirectory() !== null) return;
    const directory = buildDirectory(identity, new Map(), conversations, null);
    setDirectory(directory);
    persistDirectory(false);
    pruneReadMarks(directory);
    await refreshLatest(directory, true);
  } catch (error) {
    if (needsSlackConnection(error)) retryAt = Date.now() + RETRY_DISCONNECTED_MS;
  }
}

const MEMBERSHIP_EVERY = 5;

/** Background refresh behind Home's Slack unreads, Command Palette channels, and the unread dot. */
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
  }
  const current = readSlackDirectory();
  if (current !== null) await refreshLatest(current, tick % 10 === 0);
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
  const current = readSlackDirectory();
  if (current !== null) pruneReadMarks(current);
}

export interface SlackChangeNotice {
  readonly type: "message" | "message_changed" | "message_deleted" | "reaction";
  readonly ts: string;
  readonly threadTs: string | null;
  readonly user: string | null;
}

const MEMBERSHIP_GAP_MS = 5 * 60_000;

/** Applies live Slack notices so unread indicators update immediately. */
export async function applySlackChanges(
  channel: string,
  notices: ReadonlyArray<SlackChangeNotice>,
) {
  await cacheReady;
  let directory = readSlackDirectory();
  if (directory === null) return;
  if (!directory.conversationsById.has(channel) && Date.now() - membershipAt > MEMBERSHIP_GAP_MS) {
    await refreshMembership();
    directory = readSlackDirectory();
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
  if (previous !== undefined) seedMarks({ [readKey]: previous });
  for (const notice of added) {
    noteLatest(channel, notice.ts);
    if (notice.user === identity.user_id) markRead(readKey, notice.ts);
  }
  if (known && added.length > 0) {
    await checkLatest(identity, [channel], true);
  }
}

/** Clears Panther's local unread mark when the user opens a channel inside the Slack webview. */
export function markChannelReadLocally(channel: string) {
  const directory = readSlackDirectory();
  if (directory === null) return;
  const latest = directory.latest.get(channel);
  if (latest !== undefined) {
    markRead(markKey(directory.identity.team_id, channel), latest);
  }
}

const requestedUsers = new Set<string>();
const deferredUsers = new Set<string>();

export async function ensureUsers(ids: Iterable<string | undefined>) {
  const directory = readSlackDirectory();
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

export async function ensureBots(messages: ReadonlyArray<SlackMessage>) {
  const directory = readSlackDirectory();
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

export async function ensureConversation(channel: string) {
  const directory = readSlackDirectory();
  if (
    directory === null ||
    directory.conversationsById.has(channel) ||
    requestedConversations.has(channel)
  ) {
    return;
  }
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

/** Kept for connections.ts after a Slack reconnect; Slack web now handles write scopes itself. */
export function clearRefusedScopes() {}

export function useUnreadConversations(): ReadonlySet<string> {
  const marks = useReadMarks();
  const directory = useSlackState((current) => current.directory);
  if (directory.status !== "ready") return new Set();
  const team = directory.directory.identity.team_id;
  return new Set(
    directory.directory.conversations
      .filter((conversation) =>
        isUnread(
          directory.directory.latest.get(conversation.id),
          marks[markKey(team, conversation.id)],
        ),
      )
      .map((conversation) => conversation.id),
  );
}

export function useSlackUnread(): boolean {
  return useUnreadConversations().size > 0;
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
  ]) {
    seen.clear();
  }
  for (const listener of listeners) listener();
});
