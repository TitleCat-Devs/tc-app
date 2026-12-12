import { useState } from "react";

import { errorMessage } from "../errorMessage";
import { useTitlecatQuery } from "../useTitlecatQuery";

// Keep cursor pages scoped to the first response. A refresh, account change or sign-out
// invalidates both the visible results and any continuation still in flight.
export function useSharedMailPages<P extends { readonly next_page: string }>(
  key: string,
  load: (signal: AbortSignal, page?: string) => Promise<P>,
  merge: (current: P, next: P) => P,
) {
  const first = useTitlecatQuery(key, async (signal) => ({ signal, page: await load(signal) }));
  const [more, setMore] = useState<{
    readonly first: P;
    readonly data: P;
    readonly loading: boolean;
    readonly error: string | null;
  } | null>(null);
  const initial = first.status === "ready" ? first.data : null;
  const current = more?.first === initial?.page ? more : null;
  const data = current?.data ?? initial?.page;
  const loadMore = () => {
    if (!initial || !data?.next_page || current?.loading) return;
    const { page, signal } = initial;
    setMore({ first: page, data, loading: true, error: null });
    void load(signal, data.next_page).then(
      (next) => {
        if (!signal.aborted) {
          setMore({ first: page, data: merge(data, next), loading: false, error: null });
        }
      },
      (error: unknown) => {
        if (!signal.aborted) {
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
