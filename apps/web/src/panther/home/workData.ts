import { use, useState } from "react";

import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { LIVE_REFRESH_MIN_INTERVAL_MS, useLiveRefresh } from "../../hooks/useLiveRefresh";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { canAcceptHandover, sessionTitle } from "../team-sessions/teamSessions";
import { listTeamQuestions, listTeamSessions } from "../team-sessions/teamSessionsApi";
import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { reloadSharedTitlecatQueries, useSharedTitlecatQuery } from "../useTitlecatQuery";
import {
  fetchAutomation,
  fetchWork,
  HANDOVERS_KEY,
  QUESTIONS_KEY,
  workQueryKey,
  type SupportRow,
  type WorkView,
} from "./workApi";
import { nextKitDeadline } from "./workLogic";

const TEAM_KEYS = [HANDOVERS_KEY, QUESTIONS_KEY];
const INBOX_KEYS = [...TEAM_KEYS, workQueryKey("attention")];
const lastRead = new Map<string, number>();
onTitlecatSessionReset(() => lastRead.clear());

// The rail subscribes to the same first pages as Needs you. Don't restart a read on mount
// or when a foreground refresh and the coarse Home timer coincide.
function useWorkQuery<A>(key: string, load: (signal: AbortSignal) => Promise<A>) {
  return useSharedTitlecatQuery(key, (signal) => {
    if (INBOX_KEYS.includes(key)) lastRead.set(key, Date.now());
    return load(signal);
  });
}

function refreshWork(
  keys: ReadonlyArray<string>,
  before = Date.now() - LIVE_REFRESH_MIN_INTERVAL_MS,
) {
  const stale = keys.filter(
    (key) => !INBOX_KEYS.includes(key) || (lastRead.get(key) ?? Infinity) <= before,
  );
  if (!stale.length) return false;
  reloadSharedTitlecatQueries(...stale);
  return true;
}

export function refreshInboxInBackground() {
  refreshWork(INBOX_KEYS);
}

export function reloadTeamInbox(changedAt: number) {
  // A local mutation may already have refreshed one of the pages during the notice batch.
  refreshWork(TEAM_KEYS, changedAt);
}

// Read the wall clock on a new snapshot, then wake once at the next expiry or follow-up.
export function useKitClock(rows: readonly SupportRow[] | undefined) {
  return useWorkClock(rows, nextKitDeadline);
}

export function useWorkClock<A>(rows: A, deadline: (rows: A, now: number) => number | null) {
  const read = () => ({ rows, at: Date.now() });
  const [snapshot, setSnapshot] = useState(read);
  const expired = useDeadlinePassed(deadline(snapshot.rows, snapshot.at));
  if (snapshot.rows !== rows || expired) setSnapshot(read);
  return snapshot.at;
}

// Refresh only while visible. Reads do not start an agent, fetch transcripts or run Kit.
function useRefreshWork(key: string, enabled: boolean, interval = 60_000) {
  const panel = usePantherPanelHost();
  const hidden = use(HiddenThreadContext);
  const active = !hidden && (panel === null || panel.active);
  useLiveRefresh(() => navigator.onLine && refreshWork([key]), {
    key,
    enabled: active && enabled,
    intervalMs: interval,
  });
}

type Reader = "page" | "badge";

export function useHomeWork(view: WorkView, page: number, reader: Reader = "page") {
  const key = workQueryKey(view, page);
  const priority = reader === "badge" ? "background" : undefined;
  const state = useWorkQuery(key, (signal) => fetchWork({ view, page }, signal, priority));
  useRefreshWork(
    key,
    reader === "page" &&
      (state.status === "error" ||
        (state.status === "ready" && state.data?.supportEnabled === true)),
  );
  return state;
}

export function useHomeAutomation() {
  const key = workQueryKey("automation");
  const state = useSharedTitlecatQuery(key, fetchAutomation);
  useRefreshWork(
    key,
    state.status === "error" || (state.status === "ready" && state.data?.supportEnabled === true),
  );
  return state;
}

function useSessionInbox<A>(
  key: string,
  reader: Reader,
  load: (signal: AbortSignal) => Promise<A>,
) {
  const state = useWorkQuery(key, async (signal) => {
    try {
      return await load(signal);
    } catch (error) {
      const status = titlecatErrorStatus(error);
      if (status === 404 || status === 405) return null;
      throw error;
    }
  });
  useRefreshWork(
    key,
    reader === "page" &&
      (state.status === "error" || (state.status === "ready" && state.data !== null)),
    180_000,
  );
  return state;
}

export function useHomeHandovers(reader: Reader = "page") {
  const priority = reader === "badge" ? "background" : undefined;
  return useSessionInbox(HANDOVERS_KEY, reader, async (signal) => {
    const { sessions, viewer, total } = await listTeamSessions(
      { source: "panther", handovers: true, limit: 3 },
      signal,
      priority,
    );
    return {
      total,
      offers: sessions
        .filter((session) => canAcceptHandover(session, viewer))
        .map((session) => ({
          id: session.id,
          version: session.version,
          title: sessionTitle(session),
          owner: session.owner,
          updatedAt: session.updatedAt,
        })),
    };
  });
}

export function useHomeQuestions(cursor: number, reader: Reader = "page") {
  const key = cursor === 0 ? QUESTIONS_KEY : `${QUESTIONS_KEY}:${cursor}`;
  const priority = reader === "badge" ? "background" : undefined;
  return useSessionInbox(key, reader, async (signal) => {
    const { questions, nextCursor } = await listTeamQuestions(
      { cursor, limit: 3 },
      signal,
      priority,
    );
    return {
      items: questions.map(({ id, sessionId, title, status, asker, owner, updatedAt }) => ({
        id,
        sessionId,
        title,
        status,
        colleague: status === "open" ? asker : owner,
        updatedAt,
        action:
          status === "open"
            ? "Answer a question"
            : status === "answered"
              ? "Read a reply"
              : "Question declined",
      })),
      nextCursor,
    };
  });
}
