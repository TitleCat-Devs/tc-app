import { useEffect, useRef, useState } from "react";

import { errorMessage } from "../errorMessage";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { useTitlecatQuery, type TitlecatQueryState } from "../useTitlecatQuery";
import { mergeMailPages, type SharedMailbox } from "./sharedMail";
import {
  readSharedPage,
  useRefreshSharedMailList,
  useSharedMailFirstPage,
} from "./useMailAccounts";

export function useSharedMailList(account: SharedMailbox) {
  const first = useSharedMailFirstPage(account);
  const pages = useCursorPages(
    first,
    (signal, page) => readSharedPage(account, signal, page),
    (current, next) => ({ ...next, threads: mergeMailPages(current.threads, next.threads) }),
  );
  useRefreshSharedMailList(
    account,
    first.status === "ready" && pages.data === first.data.page && !pages.loadingMore,
  );
  return pages;
}

// Keep cursor pages scoped to the first response. A refresh, account change or sign-out
// invalidates both the visible results and any continuation still in flight.
export function useSharedMailPages<P extends { readonly next_page: string }>(
  key: string,
  load: (signal: AbortSignal, page?: string) => Promise<P>,
  merge: (current: P, next: P) => P,
) {
  const first = useTitlecatQuery(key, async (signal) => ({ signal, page: await load(signal) }));
  return useCursorPages(first, load, merge);
}

function useCursorPages<P extends { readonly next_page: string }>(
  first: TitlecatQueryState<{ readonly signal: AbortSignal; readonly page: P }> & {
    readonly reload: () => void;
  },
  load: (signal: AbortSignal, page: string) => Promise<P>,
  merge: (current: P, next: P) => P,
) {
  const [more, setMore] = useState<{
    readonly first: P;
    readonly data: P;
    readonly loading: boolean;
    readonly error: string | null;
  } | null>(null);
  const initial = first.status === "ready" ? first.data : null;
  const current = more?.first === initial?.page ? more : null;
  const data = current?.data ?? initial?.page;
  const continuation = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- continuations belong to this reader even when its first page stays cached
  useEffect(() => {
    if (!initial) return;
    const controller = new AbortController();
    continuation.current = controller;
    return () => controller.abort();
  }, [initial]);
  const loadMore = () => {
    const reader = continuation.current;
    if (!reader || !initial || initial.signal.aborted || !data?.next_page || current?.loading)
      return;
    const { page } = initial;
    const signal = AbortSignal.any([initial.signal, reader.signal]);
    setMore({ first: page, data, loading: true, error: null });
    void load(signal, data.next_page).then(
      (next) => {
        if (!signal.aborted) {
          setMore({ first: page, data: merge(data, next), loading: false, error: null });
        }
      },
      (error: unknown) => {
        if (!signal.aborted) {
          const status = titlecatErrorStatus(error);
          if (status === 403 || status === 404) {
            first.reload();
            return;
          }
          setMore({ first: page, data, loading: false, error: errorMessage(error) });
        }
      },
    );
  };
  return {
    state: first,
    data,
    loadMore,
    loadingMore: current?.loading ?? false,
    moreError: current?.error,
  };
}
