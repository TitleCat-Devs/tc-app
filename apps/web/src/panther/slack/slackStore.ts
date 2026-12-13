import { useSyncExternalStore } from "react";

import { errorMessage } from "../errorMessage";
import { mapLimit } from "../mapLimit";
import { cacheReady, clearCacheKeys, readCache, writeCache } from "../persistedCache";
import { isTitlecatSignedIn, titlecatErrorCode } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import {
  fetchBot,
  fetchConversation,
  fetchIdentity,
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
import { unresolvedUserIds } from "./slackLogic";

// On-demand Slack metadata cache (identity, users, bots, conversations) for channel deep-linking,
// Command Palette jumping, and resolving author/channel names on Slack WorkObjects.

export interface SlackDirectory {
  /** A cached directory can label search results before the current account has been checked. */
  readonly verified: boolean;
  readonly identity: SlackIdentity;
  readonly users: ReadonlyMap<string, SlackUser>;
  readonly bots: ReadonlyMap<string, SlackBot>;
  readonly conversations: ReadonlyArray<SlackConversation>;
  readonly conversationsById: ReadonlyMap<string, SlackConversation>;
}

export type DirectoryState =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "error"; readonly message: string; readonly needsConnection: boolean }
  | { readonly status: "ready"; readonly directory: SlackDirectory };

interface SlackState {
  readonly verifiedTeam?: string;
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

// auth.test can finish well before Slack's paginated user and channel lists.
export function readVerifiedSlackTeam() {
  return state.directory.status === "error" ? null : (state.verifiedTeam ?? null);
}

// Directory membership is incomplete for deep links. The service authorizes each viewer's badges.
function isCurrentSlackWorkspace(directory: SlackDirectory | null, teamId: string | null) {
  return !!teamId && !!directory?.verified && directory.identity.team_id === teamId;
}

export function isPublicSlackChannel(
  directory: SlackDirectory | null,
  teamId: string | null,
  channel: string,
) {
  if (!directory || !isCurrentSlackWorkspace(directory, teamId)) return false;
  const conversation = directory.conversationsById.get(channel);
  return (
    /^C[A-Z0-9]{1,31}$/.test(channel) &&
    conversation?.id === channel &&
    conversation.is_private === false &&
    conversation.is_channel !== false &&
    !conversation.is_im &&
    !conversation.is_mpim &&
    !conversation.is_group &&
    !conversation.is_archived
  );
}

export const needsSlackConnection = (error: unknown) => {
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
    verified: true,
    identity,
    users,
    bots: sameAccount ? previous.bots : new Map(),
    conversations: visible,
    conversationsById: new Map(visible.map((conversation) => [conversation.id, conversation])),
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
  setDirectory({
    ...buildDirectory(stored.identity, users, stored.conversations, null),
    verified: false,
  });
});

let directoryLifetime = new AbortController();
let fullLoadStarted = false;
let directoryRequest: Promise<void> | null = null;

/** A Slack OAuth reconnect can replace the account without changing the TitleCat login. */
export function slackAccountSignal() {
  return directoryLifetime.signal;
}

// A batch of references can arrive before the full directory. Share only the workspace check.
let identityCheck: ReturnType<typeof fetchIdentity> | undefined;
export function verifySlackIdentity() {
  if (identityCheck) return identityCheck;
  const signal = AbortSignal.any([slackAccountSignal(), AbortSignal.timeout(15_000)]);
  const request = fetchIdentity(signal).then((identity) => {
    signal.throwIfAborted();
    setState((current) => ({ ...current, verifiedTeam: identity.team_id }));
    return identity;
  });
  const clear = () => {
    if (identityCheck === request) identityCheck = undefined;
  };
  identityCheck = request;
  signal.addEventListener("abort", clear, { once: true });
  void request.catch((error: unknown) => {
    if (!needsSlackConnection(error)) clear();
  });
  return request;
}

export async function requireSlackDirectory(signal: AbortSignal) {
  signal.throwIfAborted();
  ensureSlackDirectory();
  await directoryRequest;
  signal.throwIfAborted();
  if (state.directory.status === "ready" && state.directory.directory.verified)
    return state.directory.directory;
  if (state.directory.status === "error" && state.directory.needsConnection)
    throw new Error("Connect Slack to add a conversation to your draft.");
  throw new Error("Couldn’t load your Slack workspace. Check the connection and try again.");
}

export function requestSlackReconnect() {
  clearSlackWorkspace();
  setState(() => ({
    directory: { status: "error", message: "Connect Slack to continue.", needsConnection: true },
  }));
}

/** Loads identity, users, and conversations once per session when Slack is opened. */
export function ensureSlackDirectory() {
  if (!isTitlecatSignedIn()) return;
  const { status } = state.directory;
  if (status !== "idle" && !(status === "ready" && !fullLoadStarted)) return;
  fullLoadStarted = true;
  const { signal } = directoryLifetime;
  directoryRequest ??= loadFullDirectory(signal).finally(() => {
    if (!signal.aborted) directoryRequest = null;
  });
}

async function loadFullDirectory(signal: AbortSignal) {
  const previous = readSlackDirectory();
  if (previous === null) setState((current) => ({ ...current, directory: { status: "loading" } }));
  try {
    const [identity, users, conversations] = await Promise.all([
      verifySlackIdentity(),
      fetchUsers(signal),
      fetchMyConversations(signal),
    ]);
    if (signal.aborted) return;
    const directory = buildDirectory(
      identity,
      new Map(users.map((user) => [user.id, user])),
      conversations,
      readSlackDirectory(),
    );
    setDirectory(directory);
    persistDirectory(true);
    void ensureUsers([
      ...directory.conversations.map((conversation) => conversation.user),
      ...deferredUsers,
    ]);
    deferredUsers.clear();
  } catch (error) {
    if (signal.aborted) return;
    const needsConnection = needsSlackConnection(error);
    if (!needsConnection && previous?.verified && previous.users.size > 0) return;
    setState((current) => ({
      ...current,
      directory: { status: "error", message: errorMessage(error), needsConnection },
    }));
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
  const { signal } = directoryLifetime;
  const batch = missing.slice(0, 40);
  for (const id of batch) requestedUsers.add(id);
  const fetched = await mapLimit(batch, 4, async (id) =>
    signal.aborted ? null : fetchUser(id, signal).catch(() => null),
  );
  if (signal.aborted) return;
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
  const { signal } = directoryLifetime;
  const batch = missing.slice(0, 20);
  for (const id of batch) requestedBots.add(id);
  const fetched = await mapLimit(batch, 4, async (id) =>
    signal.aborted ? null : fetchBot(id, signal).catch(() => null),
  );
  if (signal.aborted) return;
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
  const { signal } = directoryLifetime;
  requestedConversations.add(channel);
  const conversation = await fetchConversation(channel, signal).catch(() => null);
  if (signal.aborted || conversation === null) return;
  updateDirectory((current) => ({
    ...current,
    conversationsById: new Map(current.conversationsById).set(conversation.id, conversation),
  }));
}

export function clearSlackWorkspace() {
  directoryLifetime.abort();
  directoryLifetime = new AbortController();
  clearCacheKeys("slack:");
  state = INITIAL_STATE;
  fullLoadStarted = false;
  directoryRequest = null;
  for (const seen of [requestedUsers, deferredUsers, requestedBots, requestedConversations]) {
    seen.clear();
  }
  for (const listener of listeners) listener();
}

onTitlecatSessionReset(clearSlackWorkspace);
