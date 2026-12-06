import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  type GmailLabel,
  type GmailThread,
  countDrafts,
  countThreads,
  getThread,
  getThreadMetadata,
  listLabels,
  listThreads,
  mapLimit,
  modifyThread,
} from "./gmailApi";
import {
  applyLabelChange,
  belongsInView,
  effectiveChange,
  invertChange,
  type LabelChange,
  type MailView,
  summarizeThread,
  type ThreadSummary,
  threadListQuery,
  unreadCountDelta,
  userLabelsForList,
} from "./mailModel";

type Loaded<A> =
  | { readonly key: string; readonly status: "ready"; readonly data: A }
  | { readonly key: string; readonly status: "error"; readonly error: unknown };

interface ThreadPage {
  readonly threads: readonly ThreadSummary[];
  readonly nextPageToken: string | undefined;
  /** When the first page was read; list dates are relative to it. */
  readonly fetchedAt: number;
}

export type MailLoadState<A> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: unknown }
  | { readonly status: "ready"; readonly data: A };

function current<A>(loaded: Loaded<A> | null, key: string): MailLoadState<A> {
  if (loaded?.key !== key) return { status: "loading" };
  return loaded.status === "ready"
    ? { status: "ready", data: loaded.data }
    : { status: "error", error: loaded.error };
}

function patchThreadLabels(thread: GmailThread, change: LabelChange): GmailThread {
  if (!thread.messages) return thread;
  return {
    ...thread,
    messages: thread.messages.map((message) => ({
      ...message,
      labelIds: applyLabelChange(message.labelIds ?? [], change),
    })),
  };
}

function threadLabelUnion(thread: GmailThread) {
  return [...new Set(thread.messages?.flatMap((message) => message.labelIds ?? []) ?? [])];
}

export interface LabelAction {
  readonly threadId: string;
  readonly change: LabelChange;
  readonly run: () => Promise<unknown>;
}

/**
 * Mailbox state for one view: the paged thread list, folder counts and the open thread. Label
 * changes apply immediately and roll back if Gmail rejects them; refreshes keep pending changes
 * applied so a poll never flashes an archived thread back in.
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
  const [listGeneration, setListGeneration] = useState(0);
  const listKey = `${viewKey}#${listGeneration}`;
  const [list, setList] = useState<Loaded<ThreadPage> | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [labels, setLabels] = useState<Loaded<ReadonlyMap<string, GmailLabel>> | null>(null);
  const [detailGeneration, setDetailGeneration] = useState(0);
  const detailKey = `${threadId ?? ""}#${detailGeneration}`;
  const [detail, setDetail] = useState<Loaded<GmailThread> | null>(null);
  const summaries = useRef(new Map<string, ThreadSummary>());
  const pending = useRef(new Map<string, LabelChange[]>());

  const withPending = (summary: ThreadSummary) => {
    let labelIds = summary.labelIds;
    for (const change of pending.current.get(summary.id) ?? []) {
      labelIds = applyLabelChange(labelIds, change);
    }
    return labelIds === summary.labelIds ? summary : { ...summary, labelIds };
  };

  const loadPage = async (pageToken: string | undefined, signal: AbortSignal) => {
    const page = await listThreads(
      { ...threadListQuery(view), ...(pageToken ? { pageToken } : {}) },
      signal,
    );
    const threads = await mapLimit(page.threads ?? [], 8, async (thread) => {
      const cached = summaries.current.get(`${thread.id}:${thread.historyId ?? ""}`);
      if (cached) return cached;
      const summary = summarizeThread(await getThreadMetadata(thread.id, signal), myEmail);
      summaries.current.set(`${thread.id}:${thread.historyId ?? summary.historyId}`, summary);
      return summary;
    });
    return {
      threads: threads.map(withPending).filter((summary) => belongsInView(view, summary.labelIds)),
      nextPageToken: page.nextPageToken,
      fetchedAt: Date.now(),
    };
  };

  const loadLabels = async (signal: AbortSignal) => {
    const all = await listLabels(signal);
    const counted = [
      ...all.filter((label) => label.id === "INBOX" || label.id === "SPAM"),
      ...userLabelsForList(all),
    ];
    const [unread, drafts] = await Promise.all([
      mapLimit(counted, 6, (label) => countThreads([label.id, "UNREAD"], signal)),
      countDrafts(signal),
    ]);
    const byId = new Map(all.map((label) => [label.id, label]));
    counted.forEach((label, index) =>
      byId.set(label.id, { ...label, threadsUnread: unread[index] ?? 0 }),
    );
    const draftLabel = byId.get("DRAFT");
    if (draftLabel) byId.set("DRAFT", { ...draftLabel, messagesTotal: drafts });
    return byId;
  };

  const startList = useEffectEvent((key: string, signal: AbortSignal) => {
    loadPage(undefined, signal).then(
      (data) => setList({ key, status: "ready", data }),
      (error: unknown) => {
        if (!signal.aborted) setList({ key, status: "error", error });
      },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the Gmail thread list for the current view
  useEffect(() => {
    const controller = new AbortController();
    startList(listKey, controller.signal);
    return () => controller.abort();
  }, [listKey]);

  const startLabels = useEffectEvent((signal: AbortSignal) => {
    loadLabels(signal).then(
      (data) => setLabels({ key: "labels", status: "ready", data }),
      (error: unknown) => {
        if (!signal.aborted) setLabels({ key: "labels", status: "error", error });
      },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Gmail labels and their counts once
  useEffect(() => {
    const controller = new AbortController();
    startLabels(controller.signal);
    return () => controller.abort();
  }, []);

  const listState = current(list, listKey);
  const labelState = current(labels, "labels");
  const detailState = threadId === undefined ? null : current(detail, detailKey);

  const loadMore = async () => {
    if (loadingMore || listState.status !== "ready" || !listState.data.nextPageToken) return;
    const key = listKey;
    setLoadingMore(true);
    const next = await loadPage(listState.data.nextPageToken, new AbortController().signal).catch(
      () => null,
    );
    setLoadingMore(false);
    if (next === null) return;
    setList((previous) => {
      if (previous?.key !== key || previous.status !== "ready") return previous;
      const seen = new Set(previous.data.threads.map((thread) => thread.id));
      return {
        ...previous,
        data: {
          threads: [
            ...previous.data.threads,
            ...next.threads.filter((thread) => !seen.has(thread.id)),
          ],
          nextPageToken: next.nextPageToken,
          fetchedAt: previous.data.fetchedAt,
        },
      };
    });
  };

  /** Re-reads the first page, counts and the open thread without discarding loaded pages. */
  const refresh = async () => {
    const key = listKey;
    const signal = new AbortController().signal;
    const [fresh, nextLabels] = await Promise.all([
      loadPage(undefined, signal).catch(() => null),
      loadLabels(signal).catch(() => null),
    ]);
    if (nextLabels) setLabels({ key: "labels", status: "ready", data: nextLabels });
    if (fresh) {
      setList((previous) => {
        if (previous?.key !== key) return previous;
        if (previous.status !== "ready") return { key, status: "ready", data: fresh };
        const freshIds = new Set(fresh.threads.map((thread) => thread.id));
        const oldest = fresh.threads.at(-1)?.date ?? Number.POSITIVE_INFINITY;
        const hadMorePages = previous.data.threads.length > fresh.threads.length;
        const tail = hadMorePages
          ? previous.data.threads.filter(
              (thread) => !freshIds.has(thread.id) && thread.date < oldest,
            )
          : [];
        return {
          key,
          status: "ready",
          data: {
            threads: [...fresh.threads, ...tail],
            nextPageToken: hadMorePages ? previous.data.nextPageToken : fresh.nextPageToken,
            fetchedAt: fresh.fetchedAt,
          },
        };
      });
    }
    if (detailState?.status === "ready") {
      const openSummary = fresh?.threads.find((thread) => thread.id === threadId);
      if (openSummary === undefined || openSummary.historyId !== detailState.data.historyId) {
        setDetailGeneration((value) => value + 1);
      }
    }
  };

  const adjustCounts = (delta: ReadonlyMap<string, number>) => {
    if (delta.size === 0) return;
    setLabels((previous) => {
      if (previous?.status !== "ready") return previous;
      const next = new Map(previous.data);
      for (const [labelId, change] of delta) {
        const label = next.get(labelId);
        if (label) {
          next.set(labelId, {
            ...label,
            threadsUnread: Math.max(0, (label.threadsUnread ?? 0) + change),
          });
        }
      }
      return { ...previous, data: next };
    });
  };

  const applyLocally = (action: Omit<LabelAction, "run">, change: LabelChange) => {
    setList((previous) => {
      if (previous?.status !== "ready") return previous;
      return {
        ...previous,
        data: {
          ...previous.data,
          threads: previous.data.threads
            .map((thread) =>
              thread.id === action.threadId
                ? { ...thread, labelIds: applyLabelChange(thread.labelIds, change) }
                : thread,
            )
            .filter(
              (thread) => thread.id !== action.threadId || belongsInView(view, thread.labelIds),
            ),
        },
      };
    });
    setDetail((previous) =>
      previous?.status === "ready" && previous.data.id === action.threadId
        ? { ...previous, data: patchThreadLabels(previous.data, change) }
        : previous,
    );
  };

  const summaryFor = (id: string) =>
    listState.status === "ready"
      ? listState.data.threads.find((thread) => thread.id === id)
      : undefined;

  /**
   * Applies a label change optimistically. Returns whether the thread left the current view so the
   * caller can move to the next one; `settled` resolves `false` when Gmail rejected it.
   * `knownLabels` covers a thread that is in neither the list nor the rendered detail yet.
   */
  const changeLabels = (action: LabelAction, knownLabels?: readonly string[]) => {
    const summary = summaryFor(action.threadId);
    const openThread =
      detailState?.status === "ready" && detailState.data.id === action.threadId
        ? detailState.data
        : undefined;
    const before =
      summary?.labelIds ?? knownLabels ?? (openThread ? threadLabelUnion(openThread) : []);
    const index =
      listState.status === "ready"
        ? listState.data.threads.findIndex((thread) => thread.id === action.threadId)
        : -1;
    const change = effectiveChange(before, action.change);
    const after = applyLabelChange(before, change);
    const leavesView = summary !== undefined && !belongsInView(view, after);
    if (change.add.length === 0 && change.remove.length === 0) {
      return { leavesView: false, settled: Promise.resolve(true) };
    }
    applyLocally(action, change);
    adjustCounts(unreadCountDelta(before, after));
    const queue = pending.current.get(action.threadId) ?? [];
    queue.push(change);
    pending.current.set(action.threadId, queue);
    const settle = () => {
      const remaining = (pending.current.get(action.threadId) ?? []).filter(
        (entry) => entry !== change,
      );
      if (remaining.length > 0) pending.current.set(action.threadId, remaining);
      else pending.current.delete(action.threadId);
    };
    const settled = action.run().then(
      () => {
        settle();
        return true;
      },
      () => {
        settle();
        const inverse = invertChange(change);
        applyLocally(action, inverse);
        adjustCounts(unreadCountDelta(after, before));
        if (summary && leavesView) {
          setList((previous) => {
            if (previous?.status !== "ready") return previous;
            if (previous.data.threads.some((thread) => thread.id === summary.id)) return previous;
            const threads = [...previous.data.threads];
            threads.splice(Math.min(index, threads.length), 0, { ...summary, labelIds: before });
            return { ...previous, data: { ...previous.data, threads } };
          });
        }
        return false;
      },
    );
    return { leavesView, settled };
  };

  const startDetail = useEffectEvent((key: string, signal: AbortSignal) => {
    if (threadId === undefined) return;
    getThread(threadId, signal).then(
      (loaded) => {
        let data = loaded;
        for (const change of pending.current.get(loaded.id) ?? []) {
          data = patchThreadLabels(data, change);
        }
        setDetail({ key, status: "ready", data });
        const labelIds = threadLabelUnion(data);
        if (labelIds.includes("UNREAD")) {
          changeLabels(
            {
              threadId: data.id,
              change: { add: [], remove: ["UNREAD"] },
              run: () => modifyThread(data.id, { removeLabelIds: ["UNREAD"] }),
            },
            labelIds,
          );
        }
      },
      (error: unknown) => {
        if (!signal.aborted) setDetail({ key, status: "error", error });
      },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the open Gmail thread
  useEffect(() => {
    const controller = new AbortController();
    startDetail(detailKey, controller.signal);
    return () => controller.abort();
  }, [detailKey]);

  return {
    list: listState,
    loadingMore,
    loadMore,
    labels: labelState,
    detail: detailState,
    changeLabels,
    refresh,
    reloadList: () => setListGeneration((value) => value + 1),
    reloadDetail: () => setDetailGeneration((value) => value + 1),
  };
}
