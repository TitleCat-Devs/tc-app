import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  BookmarkIcon,
  ChevronDownIcon,
  MessagesSquareIcon,
  MonitorIcon,
  NotebookPenIcon,
  NotebookTextIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import {
  PantherLink,
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
} from "../panel/pantherRouter";
import { sessionRef, useMySessions } from "../links/itemSessionsStore";
import { usePeople } from "../people/peopleDirectory";
import { SessionToolbar } from "./SessionFilters";
import { MyThreads, useMyThreads } from "./MyThreads";
import { ShareCheckpoint } from "./CheckpointEditor";
import { SessionDetail } from "./SessionDetail";
import {
  SessionAvatar,
  SessionPerson,
  sessionName,
  SessionPager,
  SessionStatus,
  SessionTime,
  SIGN_IN_REASON,
  useSessionPages,
  type SessionPages,
} from "./SessionParts";
import {
  canAcceptHandover,
  parseSessionFilters,
  sessionSearch,
  sessionTitle,
  type SessionFilters,
} from "./teamSessions";
import { listTeamSessions, type SessionSearchResult, type TeamSession } from "./teamSessionsApi";
import { useSessionEpoch, useSessionQuery } from "./useSessionQuery";

export function TeamSessionsPage() {
  const epoch = useSessionEpoch();
  return <SessionWorkspace key={epoch} />;
}

function SessionWorkspace() {
  const { searchParams } = usePantherLocation();
  const filters = parseSessionFilters(searchParams);
  // Keep freeform searches out of saved panel URLs. Other workspace pages can still link a query.
  const [lastQuery, setLastQuery] = useState("");
  const query = filters.q || lastQuery;
  return (
    <PantherPage title="Team sessions">
      <div className="@container/sessions flex min-h-0 min-w-0 flex-1 flex-col">
        <SessionBrowser
          key={JSON.stringify([query, filters])}
          filters={filters}
          query={query}
          onSearch={setLastQuery}
          share={searchParams.get("share")}
          id={searchParams.get("session")}
          questionId={searchParams.get("question")}
        />
      </div>
    </PantherPage>
  );
}

function SessionBrowser({
  filters,
  query,
  onSearch,
  id,
  questionId,
  share,
}: {
  readonly filters: SessionFilters;
  readonly query: string;
  readonly onSearch: (text: string) => void;
  readonly id: string | null;
  readonly questionId: string | null;
  readonly share: string | null;
}) {
  const host = usePantherPanelHost();
  const threadRef = host?.threadRef ?? null;
  const thread = useQuietThreadShell(threadRef);
  const canOperate = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const shareable = thread && canOperate ? threadRef : null;
  const pages = useSessionPages();
  if (share === "1" || share === "handover") {
    return (
      <ShareCheckpoint
        key={
          share === "handover"
            ? share
            : JSON.stringify([share, threadRef?.environmentId, threadRef?.threadId])
        }
        threadRef={share === "handover" ? null : shareable}
        filters={filters}
      />
    );
  }
  if (id !== null)
    return (
      <SessionDetail
        key={JSON.stringify([id, questionId, filters.view])}
        id={id}
        questionId={questionId}
        filters={filters}
      />
    );
  return (
    <SessionIndex
      filters={filters}
      search={query}
      onSearch={onSearch}
      pages={pages}
      canShare={shareable !== null}
    />
  );
}

function SessionIndex({
  filters,
  search,
  onSearch,
  pages,
  canShare,
}: {
  readonly filters: SessionFilters;
  readonly search: string;
  readonly onSearch: (text: string) => void;
  readonly pages: SessionPages;
  readonly canShare: boolean;
}) {
  const navigate = usePantherNavigate();
  const archive = filters.source !== "panther";
  const request = sessionSearch({ ...filters, q: search }, pages.cursor);
  const result = useSessionQuery(
    JSON.stringify(request),
    (signal) => listTeamSessions(request, signal),
    archive ? "once" : "live",
  );
  const threadPages = useSessionPages();
  const browseThreads = !archive && filters.view !== "handovers";
  const threadRequest = { ...request, source: "thread" as const, cursor: threadPages.cursor };
  const threads = useSessionQuery(
    JSON.stringify(threadRequest),
    (signal) => listTeamSessions(threadRequest, signal),
    browseThreads ? "live" : "off",
    browseThreads,
  );
  const viewer =
    result.status === "ready"
      ? result.data.viewer
      : threads.status === "ready"
        ? threads.data.viewer
        : undefined;
  const mine = useMyThreads(filters, search, viewer);
  const localKeys = new Set(mine.map((row) => row.key));
  const privacy = useMySessions();
  const owners = new Set([
    ...(result.status === "ready" ? result.data.owners : []),
    ...(threads.status === "ready" ? threads.data.owners : []),
  ]);
  if (mine.length && viewer) owners.add(viewer);
  const conversations =
    threads.status === "ready"
      ? threads.data.sessions.filter((session) => {
          if (
            session.source !== "thread" ||
            !session.mine ||
            !session.threadId ||
            !session.environmentId
          )
            return true;
          const key = scopedThreadKey(
            sessionRef({ threadId: session.threadId, environmentId: session.environmentId }),
          );
          return !localKeys.has(key) && !privacy.get(key)?.private;
        })
      : [];
  const hasThreads = mine.length > 0 || conversations.length > 0;
  const refresh = () => {
    result.reload();
    if (browseThreads) threads.reload();
  };
  const change = (patch: Partial<SessionFilters>) => {
    const { q, ...rest } = patch;
    if (q !== undefined) {
      onSearch(q);
      if (!filters.q && Object.keys(rest).length === 0) return;
    }
    void navigate({
      to: "/sessions",
      search: { ...filters, ...rest, q: q === undefined ? filters.q : "" },
    });
  };
  const filtered =
    !!search ||
    !!filters.owner ||
    filters.view !== "all" ||
    (archive && filters.source !== "archive");

  const split =
    conversations.length > 0 &&
    (mine.length > 0 || (result.status === "ready" && result.data.sessions.length > 0));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto flex w-full max-w-[1120px] flex-col gap-3 px-2 pt-3 pb-10 @sm/sessions:gap-4 @sm/sessions:px-3 @2xl/sessions:px-6 @2xl/sessions:pt-5 @5xl/sessions:px-8">
        <SessionToolbar
          filters={filters}
          search={search}
          owners={owners}
          viewer={viewer}
          canShare={canShare}
          canOffer={!archive && result.status === "ready"}
          change={change}
          refresh={refresh}
        />
        <div
          className={cn(
            "grid min-w-0 grid-cols-1 gap-5",
            split && "@5xl/sessions:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] @5xl/sessions:gap-8",
          )}
        >
          {browseThreads && threads.status !== "signed-out" ? (
            <TitlecatQueryView state={threads} reason={SIGN_IN_REASON}>
              {(data) =>
                conversations.length > 0 || data.nextCursor !== null || threadPages.page > 1 ? (
                  <SessionGroup
                    label={
                      filters.view === "mine"
                        ? "Your published conversations"
                        : "Team conversations"
                    }
                    icon={MessagesSquareIcon}
                  >
                    {conversations.length > 0 ? (
                      <SessionRows data={{ ...data, sessions: conversations }} filters={filters} />
                    ) : (
                      <p className="py-4 text-sm text-muted-foreground">
                        These conversations are already in Your threads.
                      </p>
                    )}
                    <SessionPager
                      pages={threadPages}
                      next={data.nextCursor}
                      label="Conversation pages"
                    />
                  </SessionGroup>
                ) : null
              }
            </TitlecatQueryView>
          ) : null}
          <div
            className={cn(
              "contents",
              split &&
                "@5xl/sessions:flex @5xl/sessions:min-w-0 @5xl/sessions:flex-col @5xl/sessions:gap-5 @5xl/sessions:border-s @5xl/sessions:ps-6",
            )}
          >
            {mine.length ? (
              <div className="order-first min-w-0">
                <SessionGroup label="Your threads" icon={MonitorIcon} total={mine.length}>
                  <MyThreads rows={mine} preview={split && filters.view !== "mine"} />
                </SessionGroup>
              </div>
            ) : null}
            <TitlecatQueryView state={result} reason={SIGN_IN_REASON}>
              {(data) =>
                data.sessions.length === 0 &&
                pages.page === 1 &&
                (hasThreads || (browseThreads && threads.status !== "ready")) ? null : data.sessions
                    .length ? (
                  <SessionGroup
                    label={
                      archive
                        ? "Archived conversations"
                        : filters.view === "handovers"
                          ? "Handover offers"
                          : "Shared checkpoints"
                    }
                    icon={
                      archive
                        ? ArchiveIcon
                        : filters.view === "handovers"
                          ? ArrowRightLeftIcon
                          : NotebookPenIcon
                    }
                    total={data.total}
                  >
                    <SessionRows data={data} filters={filters} />
                    <SessionPager label="Session pages" pages={pages} next={data.nextCursor} />
                  </SessionGroup>
                ) : (
                  <div>
                    <Empty size="compact">
                      <EmptyHeader>
                        <EmptyTitle>
                          {filtered
                            ? "No matching sessions"
                            : archive
                              ? "No archived sessions"
                              : "No threads yet"}
                        </EmptyTitle>
                        <EmptyDescription>
                          {filtered
                            ? filters.view === "handovers"
                              ? "No handovers for you match these filters."
                              : "Try a different owner or search term."
                            : archive
                              ? "Archived conversations will appear here after indexing."
                              : "Start a thread or browse earlier conversations in the tool archive."}
                        </EmptyDescription>
                      </EmptyHeader>
                      {filtered ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            change({
                              q: "",
                              owner: "",
                              source: archive ? "archive" : "panther",
                              view: "all",
                            })
                          }
                        >
                          Clear filters
                        </Button>
                      ) : !archive ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => change({ source: "archive" })}
                        >
                          <ArchiveIcon /> Browse archive
                        </Button>
                      ) : null}
                    </Empty>
                    <SessionPager label="Session pages" pages={pages} next={data.nextCursor} />
                  </div>
                )
              }
            </TitlecatQueryView>
          </div>
        </div>
      </div>
    </div>
  );
}

function SessionGroup({
  label,
  total,
  icon: Icon,
  children,
}: {
  readonly label: string;
  readonly total?: number;
  readonly icon: LucideIcon;
  readonly children: ReactNode;
}) {
  return (
    <details open className="group/list min-w-0" aria-label={label}>
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <Icon aria-hidden className="size-4 shrink-0" />
        <h2 className="text-sm font-semibold text-foreground">{label}</h2>
        {total !== undefined ? (
          <span className="text-xs tabular-nums">{total.toLocaleString()}</span>
        ) : null}
        <ChevronDownIcon className="ms-auto size-4 shrink-0 -rotate-90 group-open/list:rotate-0" />
      </summary>
      {children}
    </details>
  );
}

function entryCount(session: TeamSession) {
  const count = session.messageCount.toLocaleString();
  const plural = session.messageCount !== 1;
  if (session.source === "thread") return count + (plural ? " messages" : " message");
  if (session.source === "archive") return count + (plural ? " indexed entries" : " indexed entry");
  return count + (plural ? " checkpoints" : " checkpoint");
}

function SessionRows({
  data,
  filters,
}: {
  readonly data: SessionSearchResult;
  readonly filters: SessionFilters;
}) {
  const people = usePeople();
  return (
    <ul className="divide-y divide-border border-t border-border">
      {data.sessions.map((session) => {
        const name = sessionName(session.owner, people);
        return (
          <li key={session.id}>
            <PantherLink
              to="/sessions"
              search={{ ...filters, session: session.id }}
              className="-mx-2 flex min-h-14 items-center gap-2.5 rounded-lg px-2 py-2.5 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @sm/sessions:gap-3"
            >
              {session.source === "panther" ? (
                <span
                  aria-hidden
                  className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                >
                  <NotebookTextIcon className="size-4.5" />
                </span>
              ) : (
                <SessionAvatar name={name} mine={session.mine} />
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="line-clamp-2 text-sm font-medium wrap-anywhere" dir="auto">
                    {sessionTitle(session)}
                  </span>
                  {session.following ? (
                    <BookmarkIcon
                      aria-label="Following"
                      className="size-4 shrink-0 fill-current text-info-foreground"
                    />
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground text-xs">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <SessionPerson email={session.owner} name={session.mine ? "You" : name} />
                    <span aria-hidden>·</span>
                    <span className="shrink-0">{entryCount(session)}</span>
                  </span>
                  {session.offeredTo ? (
                    <span className="flex min-w-0 items-center gap-1 font-medium text-info-foreground">
                      <ArrowRightLeftIcon className="size-4 shrink-0" />
                      {canAcceptHandover(session, data.viewer) ? (
                        "Offered to you"
                      ) : (
                        <SessionPerson
                          email={session.offeredTo}
                          name={`Offered to ${sessionName(session.offeredTo, people)}`}
                        />
                      )}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1 text-muted-foreground text-xs">
                <SessionTime value={session.updatedAt} />
                <SessionStatus session={session} compact />
              </div>
            </PantherLink>
          </li>
        );
      })}
    </ul>
  );
}
