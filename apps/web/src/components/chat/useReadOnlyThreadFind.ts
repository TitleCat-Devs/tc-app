import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { normalizeThreadSearchQuery } from "@t3tools/shared/String";
import { searchableMessageSegments, searchablePlanSegments } from "@t3tools/shared/threadFindText";
import { countThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import { useOwnerWindow } from "../../lib/ownerWindow";
import { registerCommands } from "../../shortcuts/dispatcher";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";
import {
  isReadOnlyThreadFindTarget,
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

export function useReadOnlyThreadFind(
  root: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  items: ReadonlyArray<OrchestrationV2ProjectedTurnItem>,
  history: MessagesTimelineHistoryControls | undefined,
  theme: "dark" | "light",
) {
  const view = useOwnerWindow();
  const restore = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState(0);
  const [state, setState] = useState({ query: "", index: 0, navigationId: 0 });
  const query = open ? normalizeThreadSearchQuery(state.query) : "";
  const searching = enabled && query.length > 0;
  const { count, rows } = searching ? findRows(items, query, theme) : { count: 0, rows: [] };
  const index = state.index < count ? state.index : 0;
  const row = rows.find(({ start, hits }) => index >= start && index < start + hits);
  const counting = searching && history?.hasMoreHistory === true && !history.error;
  const error = searching && !!history?.error;
  const match = row
    ? { entryId: row.entryId, runId: row.runId, occurrence: row.hits - 1 - (index - row.start) }
    : null;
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
    return registerCommands(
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
  }, [enabled, root, view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- continue the session's authorized older-page reads while a search is open
  useEffect(() => {
    if (counting && history && !history.loading) history.onLoadEarlier();
  }, [counting, history]);

  const step = (direction: 1 | -1) =>
    setState((previous) => ({
      ...previous,
      index: stepThreadFindIndex(previous.index < count ? previous.index : 0, count, direction),
      navigationId: previous.navigationId + 1,
    }));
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
          index: 0,
          navigationId: previous.navigationId + 1,
        })),
      onRetry: () => history?.onLoadEarlier(),
      onClose: close,
      onNext: () => step(1),
      onPrevious: () => step(-1),
    },
  };
}
