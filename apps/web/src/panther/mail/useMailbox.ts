import { useEffect, useEffectEvent, useState } from "react";

import {
  applyLabelChange,
  applyUnreadDelta,
  belongsInView,
  effectiveChange,
  invertChange,
  type LabelChange,
  type MailView,
  unreadCountDelta,
} from "./mailModel";
import {
  addPendingChange,
  patchCachedThread,
  readThreadList,
  threadLabelUnion,
  updateMailFolders,
  useMailFolders,
  useThreadBody,
  useThreadList,
  writeThreadList,
} from "./mailStore";
import {
  invalidateMailSync,
  loadMoreThreads,
  loadThreadBody,
  changeThreadLabels,
  mailboxSignal,
  openReaderThread,
  prefetchMailView,
  refreshMailView,
  watchMailView,
} from "./mailSync";
import { useMailActive } from "./useMailAccounts";

type MailLoadState<A> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: unknown }
  | { readonly status: "ready"; readonly data: A };

interface LabelAction {
  readonly threadId: string;
  readonly change: LabelChange;
  readonly run: () => Promise<unknown>;
}

function loadState<A>(
  data: A | undefined,
  failure: { readonly key: string; readonly error: unknown } | null,
  key: string,
): MailLoadState<A> {
  if (data !== undefined) return { status: "ready", data };
  return failure?.key === key ? { status: "error", error: failure.error } : { status: "loading" };
}

/**
 * One view of the mailbox: the cached thread list, folder counts and the open thread, refreshed
 * underneath on mount and by the background sync. Label changes apply immediately and roll back
 * if Gmail rejects them; refreshes keep pending changes applied so a poll never flashes an
 * archived thread back in.
 */
export function useMailbox({
  view,
  threadId,
  myEmail,
  editing,
}: {
  readonly view: MailView;
  readonly threadId: string | undefined;
  readonly myEmail: string;
  readonly editing: boolean;
}) {
  const viewKey = JSON.stringify(view);
  const active = useMailActive();
  const page = useThreadList(myEmail, view);
  const latestBody = useThreadBody(myEmail, threadId);
  // A background deletion, refresh or hot-set eviction must not unmount an unsaved reply.
  const [editingBody, setEditingBody] = useState<typeof latestBody>();
  const body = editing && editingBody?.id === threadId && editingBody ? editingBody : latestBody;
  if (editingBody !== (editing ? body : undefined)) setEditingBody(editing ? body : undefined);
  const folders = useMailFolders();
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<{ key: string; error: unknown } | null>(null);
  const [detailError, setDetailError] = useState<{ key: string; error: unknown } | null>(null);
  const [verifiedDetail, setVerifiedDetail] = useState<string | null>(null);

  const summary = threadId ? page?.threads.find((thread) => thread.id === threadId) : undefined;
  const detailKey = JSON.stringify([
    myEmail,
    threadId,
    summary?.historyId,
    summary?.draftMessageId,
    editing,
  ]);
  if (verifiedDetail !== null && verifiedDetail !== detailKey) setVerifiedDetail(null);
  // The list and body can both contain the same retired Gmail revision. Verify cached drafts
  // on open, but never replace an active editor during a background mailbox refresh.
  const hasDraft =
    summary?.labelIds.includes("DRAFT") ||
    body?.messages?.some((message) => message.labelIds?.includes("DRAFT"));
  const waitingForDraft = !editing && hasDraft && verifiedDetail !== detailKey;
  const listState = loadState(page, listError, viewKey);
  const detailState =
    threadId === undefined
      ? null
      : loadState(waitingForDraft ? undefined : body, detailError, detailKey);

  const refreshList = (key: string, force: boolean) =>
    refreshMailView(view, force).then(
      () => undefined,
      (error: unknown) => setListError({ key, error }),
    );

  const loadDetail = (key: string, id: string, signal?: AbortSignal) =>
    (signal && !hasDraft
      ? openReaderThread(myEmail, id, summary, signal)
      : loadThreadBody(myEmail, id, signal)
    ).then(
      (thread) => {
        if (
          !signal?.aborted &&
          (hasDraft || thread.messages?.some((message) => message.labelIds?.includes("DRAFT")))
        )
          setVerifiedDetail(key);
      },
      (error: unknown) => {
        if (!signal?.aborted) setDetailError({ key, error });
      },
    );

  const startList = useEffectEvent((key: string) => {
    void refreshList(key, false);
    return watchMailView(view);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revalidates the cached Gmail list and keeps the background sync refreshing it
  useEffect(() => (active ? startList(viewKey) : undefined), [active, viewKey]);

  const needsDetail =
    threadId !== undefined &&
    !editing &&
    (!body ||
      waitingForDraft ||
      (!hasDraft && summary !== undefined && summary.historyId !== body.historyId));
  const startDetail = useEffectEvent((key: string, id: string, signal: AbortSignal) => {
    void loadDetail(key, id, signal);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the open Gmail thread when missing, evicted or changed
  useEffect(() => {
    if (!active || !needsDetail || threadId === undefined) return;
    const controller = new AbortController();
    startDetail(detailKey, threadId, controller.signal);
    return () => controller.abort();
  }, [active, detailKey, needsDetail, threadId]);

  const threads = page?.threads;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keep read-ahead scoped to the current account and visible page
  useEffect(() => {
    if (!active || editing || !threads?.length) return;
    const controller = new AbortController();
    void prefetchMailView(myEmail, threads, threadId, controller.signal);
    return () => controller.abort();
  }, [active, editing, myEmail, threads, threadId]);

  const loadMore = async () => {
    if (loadingMore || page?.nextPageToken === undefined) return;
    setLoadingMore(true);
    await loadMoreThreads(myEmail, view).catch(() => undefined);
    setLoadingMore(false);
  };

  /** Re-reads the first page, counts and the open thread without discarding loaded pages. */
  const refresh = async () => {
    setListError(null);
    setDetailError(null);
    await Promise.all([
      refreshList(viewKey, true),
      threadId ? loadDetail(detailKey, threadId) : undefined,
    ]);
  };

  const adjustCounts = (delta: ReadonlyMap<string, number>) =>
    updateMailFolders(myEmail, (current) => ({
      ...current,
      unread: applyUnreadDelta(current.unread, delta),
    }));

  /**
   * Applies a label change optimistically. Returns whether the thread left the current view so the
   * caller can move to the next one; `settled` resolves `false` when Gmail rejected it.
   * `knownLabels` covers a thread that is in neither the list nor the rendered detail yet.
   */
  const changeLabels = (action: LabelAction, knownLabels?: readonly string[]) => {
    const listed = page?.threads.find((thread) => thread.id === action.threadId);
    const openThread = body?.id === action.threadId ? body : undefined;
    const before =
      listed?.labelIds ?? knownLabels ?? (openThread ? threadLabelUnion(openThread) : []);
    const index = page?.threads.findIndex((thread) => thread.id === action.threadId) ?? -1;
    const change = effectiveChange(before, action.change);
    const after = applyLabelChange(before, change);
    const leavesView = listed !== undefined && !belongsInView(view, after);
    if (change.add.length === 0 && change.remove.length === 0) {
      return { leavesView: false, settled: Promise.resolve(true) };
    }
    patchCachedThread(myEmail, action.threadId, change);
    adjustCounts(unreadCountDelta(before, after));
    const settle = addPendingChange(action.threadId, change);
    const signal = mailboxSignal();
    const settled = action.run().then(
      () => {
        if (signal.aborted) return false;
        settle();
        invalidateMailSync(action.threadId);
        return true;
      },
      () => {
        if (signal.aborted) return false;
        settle();
        invalidateMailSync(action.threadId);
        patchCachedThread(myEmail, action.threadId, invertChange(change));
        adjustCounts(unreadCountDelta(after, before));
        const latest = readThreadList(myEmail, view);
        const restore =
          listed !== undefined &&
          leavesView &&
          latest !== undefined &&
          !latest.threads.some((thread) => thread.id === listed.id);
        if (restore) {
          const threads = [...latest.threads];
          threads.splice(Math.min(index, threads.length), 0, { ...listed, labelIds: before });
          writeThreadList(myEmail, { ...latest, threads });
        }
        return false;
      },
    );
    return { leavesView, settled };
  };

  // Opening a thread marks it read, again when a new message arrives while it is open.
  const readKey = body && body.id === threadId ? `${body.id}:${body.historyId ?? ""}` : null;
  const markRead = useEffectEvent(() => {
    if (body === undefined) return;
    const labelIds = threadLabelUnion(body);
    if (!labelIds.includes("UNREAD")) return;
    changeLabels(
      {
        threadId: body.id,
        change: { add: [], remove: ["UNREAD"] },
        run: () => changeThreadLabels(body.id, { removeLabelIds: ["UNREAD"] }),
      },
      labelIds,
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks the open Gmail thread read once its messages are on screen
  useEffect(() => {
    if (active && readKey !== null) markRead();
  }, [active, readKey]);

  return {
    list: listState,
    loadingMore,
    loadMore,
    labels: folders?.email === myEmail ? folders.labels : null,
    detail: detailState,
    changeLabels,
    refresh,
    reloadList: () => {
      setListError(null);
      void refreshList(viewKey, true);
    },
    reloadDetail: () => {
      if (threadId === undefined) return;
      setDetailError(null);
      void loadDetail(detailKey, threadId);
    },
  };
}
