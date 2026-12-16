import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { normalizeThreadSearchQuery } from "@t3tools/shared/String";
import { searchableMessageSegments, searchablePlanSegments } from "@t3tools/shared/threadFindText";
import { countThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import {
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type RefObject,
} from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { registerCommands } from "../../shortcuts/dispatcher";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";
import {
  isReadOnlyThreadFindTarget,
  trackReadOnlyFindPointer,
  stepThreadFindIndex,
  type ThreadFindMatch,
} from "./threadFind";

function findRows(
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  query: string,
  theme: "dark" | "light",
) {
  const rows: Array<Omit<ThreadFindMatch, "occurrence"> & { start: number; hits: number }> = [];
  let count = 0;
  for (let row = items.length - 1; row >= 0; row--) {
    const item = items[row]!.item;
    const message = item.type === "user_message" || item.type === "assistant_message";
    const segments = message
      ? searchableMessageSegments(
          {
            role: item.type === "user_message" ? "user" : "assistant",
            text: item.text,
            streaming: item.type === "assistant_message" && item.streaming,
            context: item.type === "user_message" ? item.context : undefined,
          },
          undefined,
          [],
          theme,
        )
      : item.type === "proposed_plan"
        ? searchablePlanSegments(item.markdown, undefined, theme)
        : null;
    if (!segments) continue;
    const hits = segments.reduce((sum, text) => sum + countThreadSearchOccurrences(text, query), 0);
    if (hits > 0) {
      rows.push({
        entryId: message ? item.messageId : item.id,
        runId: item.runId,
        start: count,
        hits,
      });
    }
    count += hits;
  }
  return { count, rows };
}

export interface ReadOnlyHistoryFind {
  readonly cursor: string | null;
  readonly scan: (
    cursor: string,
    signal: AbortSignal,
  ) => AsyncIterable<ReadonlyArray<OrchestrationV2ProjectedTurnItem>>;
}

async function scanHistory(
  scan: ReturnType<ReadOnlyHistoryFind["scan"]>,
  query: string,
  theme: "dark" | "light",
  update: (rows: ReturnType<typeof findRows>["rows"], done?: boolean, failed?: boolean) => void,
) {
  const rows: ReturnType<typeof findRows>["rows"] = [];
  update([]);
  try {
    for await (const page of scan) {
      rows.push(...findRows(page, query, theme).rows);
      update([...rows]);
    }
    update(rows, true);
  } catch {
    update(rows, false, true);
  }
}

export function useReadOnlyThreadFind(
  root: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  history: MessagesTimelineHistoryControls | undefined,
  theme: "dark" | "light",
  earlier?: ReadOnlyHistoryFind,
) {
  const view = useOwnerWindow();
  const restore = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(0);
  const [state, setState] = useState({
    query: "",
    selected: null as ThreadFindMatch | null,
    navigationId: 0,
  });
  const query = open ? normalizeThreadSearchQuery(state.query) : "";
  const scanQuery = useDeferredValue(query);
  const searching = enabled && query.length > 0;
  const scan = earlier?.scan;
  const cursor = earlier?.cursor ?? null;
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [pages, setPages] = useState<{
    query: string;
    cursor: string;
    rows: ReturnType<typeof findRows>["rows"];
    done: boolean;
    failed: boolean;
    attempt: number;
  } | null>(null);
  const loaded = searching ? findRows(items, query, theme) : { count: 0, rows: [] };
  const relevant =
    pages?.query === query && pages.cursor === cursor && pages.attempt === searchAttempt
      ? pages
      : null;
  const loadedIds = new Set(loaded.rows.map(({ entryId }) => entryId));
  const rows = [...loaded.rows];
  let count = loaded.count;
  for (const row of relevant?.rows ?? []) {
    if (loadedIds.has(row.entryId)) continue;
    loadedIds.add(row.entryId);
    rows.push({ ...row, start: count });
    count += row.hits;
  }
  const current = state.selected;
  const pinned =
    current &&
    rows.find(({ entryId, hits }) => entryId === current.entryId && hits > current.occurrence);
  const index = pinned ? pinned.start + pinned.hits - 1 - current.occurrence : 0;
  const row = rows.find(({ start, hits }) => index >= start && index < start + hits);
  const match = row
    ? { entryId: row.entryId, runId: row.runId, occurrence: row.hits - 1 - (index - row.start) }
    : null;
  if (searching && match && !current) setState({ ...state, selected: match });

  const counting =
    searching &&
    (scan
      ? cursor !== null && relevant?.done !== true && relevant?.failed !== true
      : history?.hasMoreHistory === true && !history.error);
  const error = searching && (!!history?.error || relevant?.failed === true);
  const jumpMissing =
    match !== null && !loaded.rows.some(({ entryId }) => entryId === match.entryId);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- search authorized history windows separately from the rendered timeline
  useEffect(() => {
    if (!enabled || !scanQuery || !scan || !cursor) return;
    const controller = new AbortController();
    const update = (rows: ReturnType<typeof findRows>["rows"], done = false, failed = false) => {
      if (!controller.signal.aborted)
        setPages({ query: scanQuery, cursor, rows, done, failed, attempt: searchAttempt });
    };
    void scanHistory(scan(cursor, controller.signal), scanQuery, theme, update);
    return () => controller.abort();
  }, [enabled, scanQuery, cursor, scan, theme, searchAttempt]);

  const close = () => {
    setOpen(false);
    restore.current?.focus();
  };
  const closeFromKey = useEffectEvent((event: KeyboardEvent) => {
    if (!open || event.key !== "Escape") return false;
    event.preventDefault();
    close();
    return true;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- route the find shortcut while this session is on screen
  useEffect(() => {
    if (!enabled) return;
    const cleanup = trackReadOnlyFindPointer(view.document);
    const unregister = registerCommands(
      {
        "chat.find": (event) => {
          event.preventDefault();
          const target = event.target;
          if (target instanceof HTMLElement && !target.closest("[data-thread-find-bar]"))
            restore.current = target;
          setOpen(true);
          setFocus((value) => value + 1);
        },
      },
      {
        view,
        capture: true,
        when: (event) =>
          root.current !== null && isReadOnlyThreadFindTarget(root.current, event.target),
        onKeyDown: (event) => closeFromKey(event),
      },
    );
    return () => {
      cleanup();
      unregister();
    };
  }, [enabled, root, view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fill in the selected row on demand before the existing timeline can scroll to it
  useEffect(() => {
    if ((jumpMissing || (!scan && counting)) && history && !history.loading && !history.error) {
      history.onLoadEarlier();
    }
  }, [counting, history, jumpMissing, scan]);

  const step = (direction: 1 | -1) => {
    const next = stepThreadFindIndex(index, count, direction);
    const row = rows.find(({ start, hits }) => next >= start && next < start + hits);
    setState((previous) => ({
      ...previous,
      selected: row
        ? { entryId: row.entryId, runId: row.runId, occurrence: row.hits - 1 - (next - row.start) }
        : null,
      navigationId: previous.navigationId + 1,
    }));
  };
  return {
    timeline: {
      findOpen: enabled && open,
      findExpanded: searching,
      findQuery: searching ? query : "",
      activeFindMatch: match,
      findNavigationId: state.navigationId,
    },
    bar: {
      open: enabled && open,
      query: state.query,
      matchCount: count,
      status: error ? ("error" as const) : counting && count === 0 ? ("loading" as const) : null,
      counting,
      activeIndex: index,
      navigationId: state.navigationId,
      settled: !counting,
      focusRequestId: focus,
      onQueryChange: (value: string) =>
        setState((previous) => ({
          query: value,
          selected: null,
          navigationId: previous.navigationId + 1,
        })),
      onRetry: () => {
        if (relevant?.failed) setSearchAttempt((value) => value + 1);
        else history?.onLoadEarlier();
      },
      onClose: close,
      onNext: () => step(1),
      onPrevious: () => step(-1),
    },
  };
}
