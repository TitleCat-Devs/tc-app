import { use, useEffect, useEffectEvent, useSyncExternalStore } from "react";

import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { useNowAfter } from "../../hooks/useDeadline";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useBackgroundRefresh } from "../backgroundRefresh";
import { errorMessage } from "../errorMessage";
import { usePantherLocation, usePantherPanelHost } from "../panel/pantherRouter";
import { titlecatErrorStatus, type TitlecatRequestOptions } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import {
  evictVolatileTitlecatQuery,
  forgetSharedTitlecatQuery,
  prefetchSharedTitlecatQuery,
  reloadSharedTitlecatQueries,
  useSharedTitlecatData,
  useSharedTitlecatQuery,
} from "../useTitlecatQuery";
import { sharedMailbox, SUPPORT_FOLDERS, TEAMMATE_FOLDERS, type SharedMailbox } from "./sharedMail";
import { fetchSharedAccounts, fetchSharedMail, type SharedAccounts } from "./sharedMailApi";

const ACCOUNTS = "volatile:shared-mail-accounts";
export const useCachedMailAccounts = () => useSharedTitlecatData<SharedAccounts>(ACCOUNTS);
const RECHECK_MS = 60_000;
const PAGE_LIMIT = 24;
const TEAMMATE_LIMIT = 4;
const pageKey = ({ mailbox, support, folder, search }: SharedMailbox) =>
  `volatile:shared-mail:${JSON.stringify([mailbox, support, folder, search])}` as const;
type PageKey = ReturnType<typeof pageKey>;
const pages = new Map<PageKey, SharedMailbox>();
const readers = new Map<PageKey, number>();
interface MailAccess extends SharedAccounts {
  readonly checkedAt: number;
  readonly offline?: string;
}
let access: MailAccess | undefined;

export function useMailActive() {
  const panel = usePantherPanelHost();
  const hidden = use(HiddenThreadContext);
  const view = useOwnerWindow();
  const visible = useSyncExternalStore(
    (listener) => subscribeDocumentActivity(listener, view),
    () => getDocumentActivity(view).visible,
  );
  return !hidden && panel?.active !== false && visible;
}

function allowed(account: SharedMailbox) {
  if (!access) return false;
  return account.support
    ? access.support === account.mailbox
    : account.route === "crm" || access.accounts.includes(account.mailbox);
}

function dropPage(key: PageKey) {
  const account = pages.get(key);
  pages.delete(key);
  if (account && allowed(account) && readers.has(key)) forgetSharedTitlecatQuery(key);
  else evictVolatileTitlecatQuery(key);
}

function rememberPage(account: SharedMailbox) {
  const key = pageKey(account);
  pages.delete(key);
  pages.set(key, account);
  for (const candidate of pages.keys()) {
    if (pages.size <= PAGE_LIMIT) break;
    if (key !== candidate && !readers.has(candidate)) dropPage(candidate);
  }
}

async function checkAccounts(
  signal: AbortSignal,
  priority?: TitlecatRequestOptions["priority"],
): Promise<MailAccess> {
  let result: SharedAccounts;
  try {
    result = await fetchSharedAccounts(signal, priority);
  } catch (error) {
    signal.throwIfAborted();
    const status = titlecatErrorStatus(error);
    if (
      access &&
      (error instanceof TypeError || status === 408 || status === 429 || (status && status >= 500))
    ) {
      return { ...access, offline: errorMessage(error) };
    }
    access = undefined;
    for (const key of pages.keys()) dropPage(key);
    throw error;
  }
  signal.throwIfAborted();
  const staffChanged =
    access && JSON.stringify(access.accounts) !== JSON.stringify(result.accounts);
  access = { ...result, checkedAt: Date.now() };
  for (const [key, account] of pages) {
    if (!allowed(account) || (staffChanged && account.route === "crm")) dropPage(key);
  }
  return access;
}

export async function readSharedPage(
  account: SharedMailbox,
  signal: AbortSignal,
  cursor?: string,
  priority: TitlecatRequestOptions["priority"] = "interactive",
) {
  if (!allowed(account)) throw new Error("Refresh access to this mailbox.");
  rememberPage(account);
  try {
    const page = await fetchSharedMail(account, signal, cursor, priority);
    signal.throwIfAborted();
    return page;
  } catch (error) {
    const status = titlecatErrorStatus(error);
    const current = pageKey(account);
    if (!signal.aborted && (status === 403 || status === 404)) {
      for (const [key, other] of pages) {
        if (other.mailbox !== account.mailbox || (!cursor && key === current)) continue;
        if (!readers.has(key)) dropPage(key);
        else if (readers.has(current)) evictVolatileTitlecatQuery(key, error);
      }
      reloadSharedTitlecatQueries(ACCOUNTS);
    }
    // A speculative failure shouldn't be the result of the user's first visit.
    if (!cursor && !signal.aborted && !readers.has(current)) dropPage(current);
    throw error;
  }
}

async function firstPage(
  account: SharedMailbox,
  signal: AbortSignal,
  priority: TitlecatRequestOptions["priority"] = "interactive",
) {
  return { signal, page: await readSharedPage(account, signal, undefined, priority) };
}

// Foreground reads bypass the queue. One speculative read leaves the other provider slots free.
const queue = new Map<PageKey, SharedMailbox>();
let priority: SharedMailbox | null = null;
let running: number | undefined;

async function drain() {
  const epoch = titlecatSessionEpoch();
  if (running === epoch) return;
  running = epoch;
  try {
    while ((priority || queue.size) && titlecatSessionEpoch() === epoch) {
      const account =
        priority ??
        [...queue.values()].find(
          (item) => item.support || item.route === "crm" || item.folder !== "all",
        ) ??
        queue.values().next().value!;
      priority = null;
      const key = pageKey(account);
      queue.delete(key);
      if (
        !access ||
        Date.now() - access.checkedAt >= 2 * RECHECK_MS ||
        !allowed(account) ||
        readers.has(key)
      )
        continue;
      await prefetchSharedTitlecatQuery(key, (signal) => firstPage(account, signal, "background"));
    }
  } finally {
    if (running === epoch) running = undefined;
  }
}

onTitlecatSessionReset(() => {
  queue.clear();
  priority = null;
  pages.clear();
  access = undefined;
});

function enqueue(routes: readonly URLSearchParams[]) {
  const added: SharedMailbox[] = [];
  if (access) {
    for (const route of routes) {
      const account = sharedMailbox(access, route);
      if (account) {
        queue.set(pageKey(account), account);
        added.push(account);
      }
    }
    queueMicrotask(() => void drain());
  }
  return () => {
    for (const account of added) {
      const key = pageKey(account);
      if (queue.get(key) === account) queue.delete(key);
    }
  };
}

export function preloadTeammate(email: string) {
  if (!access?.accounts.includes(email)) return;
  priority = sharedMailbox(access, new URLSearchParams({ mailbox: email }));
  void drain();
}

export function usePreloadTeammates(matches: readonly string[]) {
  const { searchParams } = usePantherLocation();
  const active = useMailActive() && !searchParams.get("q");
  const visible = matches.slice(0, TEAMMATE_LIMIT);
  const key = visible.join("\n");
  const start = useEffectEvent(() =>
    enqueue(visible.map((mailbox) => new URLSearchParams({ mailbox }))),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prefetches the leading visible CRM mailboxes and cancels obsolete filter results
  useEffect(() => {
    if (!active || !key) return;
    const cancel = start();
    return () => {
      priority = null;
      cancel();
    };
  }, [active, key]);
}

export function useMailAccounts() {
  const { searchParams } = usePantherLocation();
  const active = useMailActive();
  const route = searchParams.get("mailbox")?.toLowerCase();
  const query = useSharedTitlecatQuery(
    ACCOUNTS,
    (signal) => checkAccounts(signal, route ? "interactive" : "background"),
    active,
    !!route,
  );
  const accounts = query.status === "ready" ? query.data : undefined;
  // Don't unmount an unsaved Support editor just because a background window slept.
  const openedAt = useNowAfter(null);
  const expired = accounts && openedAt - accounts.checkedAt >= 2 * RECHECK_MS;
  const available = !!accounts;
  const supportAddress = accounts?.support;
  const teammate =
    route && accounts?.accounts.some((email) => email.toLowerCase() === route) ? route : null;
  const support = route === "support";
  const preload = active && !expired && !searchParams.get("q");
  const focusGapMs = route ? 15_000 : RECHECK_MS;
  useBackgroundRefresh(
    () =>
      prefetchSharedTitlecatQuery(
        ACCOUNTS,
        (signal) => checkAccounts(signal, "background"),
        focusGapMs,
      ),
    RECHECK_MS,
    active && query.status !== "signed-out",
    focusGapMs,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the visible mailbox determines which other shared folders are worth fetching
  useEffect(() => {
    if (!preload || !available) return;
    const routes = [new URLSearchParams({ mailbox: "crm" })];
    if (teammate) {
      for (const { id } of TEAMMATE_FOLDERS)
        routes.push(new URLSearchParams({ mailbox: teammate, label: id }));
    }
    if (supportAddress) {
      const folders = support ? SUPPORT_FOLDERS : [SUPPORT_FOLDERS[0]];
      for (const { id } of folders)
        routes.push(new URLSearchParams({ mailbox: "support", label: id }));
    }
    return enqueue(routes);
  }, [available, preload, support, supportAddress, teammate]);
  if (!expired) return query;
  return accounts?.offline
    ? { status: "error" as const, message: accounts.offline, reload: query.reload }
    : { status: "loading" as const, reload: query.reload };
}

export function useRefreshSharedMailList(account: SharedMailbox, showingFirst: boolean) {
  const active = useMailActive();
  useBackgroundRefresh(
    () =>
      prefetchSharedTitlecatQuery(
        pageKey(account),
        (signal) => firstPage(account, signal, "background"),
        30_000,
      ),
    RECHECK_MS,
    active && showingFirst,
    30_000,
  );
}

export function useSharedMailFirstPage(account: SharedMailbox) {
  const key = pageKey(account);
  const active = useMailActive();
  const state = useSharedTitlecatQuery(key, (signal) => firstPage(account, signal), active, true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- protects mounted readers and their pagination cursors from cache eviction
  useEffect(() => {
    readers.set(key, (readers.get(key) ?? 0) + 1);
    if (allowed(account)) rememberPage(account);
    return () => {
      const count = readers.get(key) ?? 0;
      if (count > 1) readers.set(key, count - 1);
      else {
        readers.delete(key);
        // A revocation can race the last render of a mounted reader. Don't cache its denial.
        if (!allowed(account)) dropPage(key);
      }
    };
  }, [key, account]);
  const reload = () => {
    if (account.support) {
      for (const [otherKey, other] of pages) {
        if (other.support && key !== otherKey) dropPage(otherKey);
      }
    }
    state.reload();
  };
  return { ...state, reload };
}
