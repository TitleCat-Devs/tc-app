import { useEffect, useEffectEvent, useState } from "react";

import { modifyThread } from "./gmailApi";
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
  mailboxSignal,
  refreshMailView,
  watchMailView,
} from "./mailSync";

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
}: {
  readonly view: MailView;
  readonly threadId: string | undefined;
  readonly myEmail: string;
}) {
  const viewKey = JSON.stringify(view);
  const page = useThreadList(myEmail, view);
  const body = useThreadBody(myEmail, threadId);
  const folders = useMailFolders();
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<{ key: string; error: unknown } | null>(null);
  const [detailError, setDetailError] = useState<{ key: string; error: unknown } | null>(null);

  const summary = threadId ? page?.threads.find((thread) => thread.id === threadId) : undefined;
  // A cached thread is current while its historyId matches the list's; otherwise read it again.
  const detailKey = `${threadId ?? ""}:${summary?.historyId ?? ""}:${body ? "cached" : "missing"}`;
  const listState = loadState(page, listError, viewKey);
  const detailState = threadId === undefined ? null : loadState(body, detailError, detailKey);

  const refreshList = (key: string, force: boolean) =>
    refreshMailView(view, force).then(
      () => undefined,
      (error: unknown) => setListError({ key, error }),
    );

  const loadDetail = (key: string, id: string, signal?: AbortSignal) =>
    loadThreadBody(myEmail, id, signal).catch((error: unknown) => {
      if (!signal?.aborted) setDetailError({ key, error });
    });

  const startList = useEffectEvent((key: string) => {
    void refreshList(key, false);
    return watchMailView(view);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revalidates the cached Gmail list and keeps the background sync refreshing it
  useEffect(() => startList(viewKey), [viewKey]);

  const startDetail = useEffectEvent((key: string, signal: AbortSignal) => {
    if (threadId === undefined) return;
    if (body && (summary === undefined || summary.historyId === body.historyId)) return;
    void loadDetail(key, threadId, signal);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the open Gmail thread when it isn't cached or has changed
  useEffect(() => {
    const controller = new AbortController();
    startDetail(detailKey, controller.signal);
    return () => controller.abort();
  }, [detailKey]);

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
        return true;
      },
      () => {
        if (signal.aborted) return false;
        settle();
        invalidateMailSync();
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
        run: () => modifyThread(body.id, { removeLabelIds: ["UNREAD"] }),
      },
      labelIds,
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- marks the open Gmail thread read once its messages are on screen
  useEffect(() => {
    if (readKey !== null) markRead();
  }, [readKey]);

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
