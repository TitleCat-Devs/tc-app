import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  ChevronDownIcon,
  NotebookTextIcon,
  UsersRoundIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { PageControls, useCursorPage } from "../ui/PageControls";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { PANTHER_PAGE_CONTENT, PantherPage, TitlecatQueryView } from "../PantherPage";
import {
  PantherLink,
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
} from "../panel/pantherRouter";
import { sessionRef, useMySessions } from "../links/itemSessionsStore";
import { useOpenOwnedThread } from "../links/useOpenOwnedThread";
import { usePeople } from "../people/peopleDirectory";
import { isChromeSidePanel } from "../chrome-extension/runtime";
import { SessionToolbar } from "./SessionFilters";
import { MyThreads, useMyThreads } from "./MyThreads";
import { ShareCheckpoint } from "./CheckpointEditor";
import { SessionDetail } from "./SessionDetail";
import {
  SessionAvatar,
  SessionPerson,
  sessionName,
  SessionStatus,
  SESSION_LINK,
  SessionRow,
  SessionRowContent,
} from "./SessionParts";
import {
  canAcceptHandover,
  parseSessionFilters,
  sessionQueries,
  sessionTitle,
  type SessionFilters,
} from "./teamSessions";
import {
  listTeamSessions,
  ownedTeamThreadRef,
  readOwnedTeamThreadRef,
  type SessionSearchResult,
  type TeamSession,
} from "./teamSessionsApi";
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
  const chrome = isChromeSidePanel();
  return (
    <PantherPage title="Team sessions">
      <div className="@container/sessions flex min-h-0 min-w-0 flex-1 flex-col">
        <SessionBrowser
          filters={filters}
          query={query}
          onSearch={setLastQuery}
          share={chrome ? null : searchParams.get("share")}
          id={searchParams.get("session")}
          questionId={chrome ? null : searchParams.get("question")}
          preferOriginal={searchParams.get("openOriginal") === "1"}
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
  preferOriginal,
}: {
  readonly filters: SessionFilters;
  readonly query: string;
  readonly onSearch: (text: string) => void;
  readonly id: string | null;
  readonly questionId: string | null;
  readonly share: string | null;
  readonly preferOriginal: boolean;
}) {
  const host = usePantherPanelHost();
  const threadRef = host?.threadRef ?? null;
  const thread = useQuietThreadShell(threadRef);
  const canOperate = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const shareable = thread && canOperate ? threadRef : null;
  // Changing a filter resets the cursors without taking focus away from the toolbar.
  const scope = JSON.stringify([query, filters]);
  const pages = useCursorPage(scope);
  if (share === "1" || share === "handover") {
    return (
      <ShareCheckpoint
        key={
          share === "handover"
            ? scope
            : JSON.stringify([scope, threadRef?.environmentId, threadRef?.threadId])
        }
        threadRef={share === "handover" ? null : shareable}
        filters={filters}
      />
    );
  }
  if (id !== null)
    return (
      <SessionDetail
        key={JSON.stringify([id, questionId, scope])}
        id={id}
        questionId={questionId}
        filters={filters}
        preferOriginal={preferOriginal}
      />
    );
  return (
    <SessionIndex
      filters={filters}
      scope={scope}
      search={query}
      onSearch={onSearch}
      pages={pages}
      canShare={shareable !== null}
    />
  );
}

function SessionIndex({
  filters,
  scope,
  search,
  onSearch,
  pages,
  canShare,
}: {
  readonly filters: SessionFilters;
  readonly scope: string;
  readonly search: string;
  readonly onSearch: (text: string) => void;
  readonly pages: ReturnType<typeof useCursorPage>;
  readonly canShare: boolean;
}) {
  const navigate = usePantherNavigate();
  const archive = filters.source !== "panther";
  const threadPages = useCursorPage(scope);
  const { notes: request, threads: threadRequest } = sessionQueries(
    { ...filters, q: search },
    pages.cursor,
    threadPages.cursor,
  );
  const result = useSessionQuery(
    JSON.stringify(request),
    (signal) => listTeamSessions(request, signal),
    archive ? "once" : "live",
  );
  const browseThreads = threadRequest !== null;
  const threads = useSessionQuery(
    JSON.stringify(threadRequest),
    (signal) => listTeamSessions(threadRequest!, signal),
    browseThreads ? "live" : "off",
    browseThreads,
  );
  const sharedStatus =
    (result.status === "loading" && threads.status === "loading") ||
    (result.status === "error" && threads.status === "error" && result.message === threads.message);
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
  const showPublished =
    threads.status === "ready" &&
    (conversations.length > 0 || threads.data.nextCursor !== null || threadPages.page > 1);
  const showEmptyState =
    pages.page > 1 ||
    (mine.length === 0 && (!browseThreads || (threads.status === "ready" && !showPublished)));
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

  const emptyMine = browseThreads && filters.view === "mine" && !search;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div
        className={cn(
          PANTHER_PAGE_CONTENT,
          "flex flex-col gap-3 pt-3 pb-10 @sm/sessions:gap-4 @2xl/sessions:pt-5",
        )}
      >
        <SessionToolbar
          filters={filters}
          search={search}
          owners={owners}
          viewer={viewer}
          canShare={canShare}
          status={result.status}
          change={change}
          refresh={refresh}
        />
        <div key={scope} className="grid min-w-0 grid-cols-1 gap-5">
          {mine.length ? (
            <SessionGroup label="Your threads" total={mine.length}>
              <MyThreads
                rows={mine}
                viewer={viewer}
                preview={conversations.length > 0 && filters.view !== "mine"}
              />
            </SessionGroup>
          ) : null}
          {browseThreads && !sharedStatus ? (
            <TitlecatQueryView state={threads}>
              {(data) =>
                showPublished ? (
                  <SessionGroup
                    label={
                      filters.view === "mine"
                        ? "Your published conversations"
                        : "Team conversations"
                    }
                    total={
                      threadPages.page === 1 && data.nextCursor === null
                        ? conversations.length
                        : undefined
                    }
                  >
                    {conversations.length > 0 ? (
                      <SessionRows data={{ ...data, sessions: conversations }} filters={filters} />
                    ) : (
                      <p className="py-4 text-sm text-muted-foreground">
                        No other conversations on this page.
                      </p>
                    )}
                    <PageControls
                      {...threadPages.controls("Conversation pages", data.nextCursor)}
                    />
                  </SessionGroup>
                ) : null
              }
            </TitlecatQueryView>
          ) : null}
          <TitlecatQueryView state={sharedStatus ? { ...result, reload: refresh } : result}>
            {(data) =>
              data.sessions.length > 0 ? (
                <SessionGroup
                  label={
                    archive
                      ? "Archived conversations"
                      : filters.view === "handovers"
                        ? "Handover offers"
                        : "Shared checkpoints"
                  }
                  total={data.total}
                >
                  <SessionRows data={data} filters={filters} />
                  <PageControls {...pages.controls("Session pages", data.nextCursor)} />
                </SessionGroup>
              ) : showEmptyState ? (
                <div>
                  <Empty size="compact">
                    <EmptyHeader>
                      <EmptyTitle>
                        {emptyMine
                          ? "No threads or checkpoints yet"
                          : filtered
                            ? "No matching sessions"
                            : archive
                              ? "No archived sessions"
                              : "No threads yet"}
                      </EmptyTitle>
                      <EmptyDescription>
                        {emptyMine
                          ? "Nothing on this device or shared from your account."
                          : filtered
                            ? filters.view === "handovers"
                              ? "No handovers for you match these filters."
                              : "Try a different owner or search term."
                            : archive
                              ? "Archived conversations will appear here after indexing."
                              : "Start a thread or browse earlier conversations in the tool archive."}
                      </EmptyDescription>
                    </EmptyHeader>
                    {filtered && !emptyMine ? (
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
                  <PageControls {...pages.controls("Session pages", data.nextCursor)} />
                </div>
              ) : null
            }
          </TitlecatQueryView>
        </div>
      </div>
    </div>
  );
}

function SessionGroup({
  label,
  total,
  children,
}: {
  readonly label: string;
  readonly total?: number | undefined;
  readonly children: ReactNode;
}) {
  return (
    <details open className="group/list min-w-0" aria-label={label}>
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md text-muted-foreground hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11 [&::-webkit-details-marker]:hidden">
        <ChevronDownIcon
          aria-hidden
          className="size-4 shrink-0 -rotate-90 group-open/list:rotate-0"
        />
        <h2 className="text-sm font-semibold text-foreground">{label}</h2>
        {total !== undefined ? (
          <span className="text-xs tabular-nums">{total.toLocaleString()}</span>
        ) : null}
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
  const openOriginal = useOpenOwnedThread();
  const navigate = usePantherNavigate();
  return (
    <ul className="divide-y divide-border/70 border-t border-border/70">
      {data.sessions.map((session) => {
        const name = sessionName(session.owner, people);
        return (
          <SessionRow
            key={session.id}
            updatedAt={session.updatedAt}
            trailing={
              session.source === "thread" ? (
                <span className="inline-flex items-center gap-1 pe-2">
                  <UsersRoundIcon aria-hidden className="size-3.5" /> Public
                </span>
              ) : (
                <span className="pe-2">
                  <SessionStatus session={session} compact />
                </span>
              )
            }
          >
            <PantherLink
              to="/sessions"
              search={{ ...filters, session: session.id }}
              className={SESSION_LINK}
              onClick={(event) => {
                if (
                  session.source !== "thread" ||
                  !session.mine ||
                  event.defaultPrevented ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey ||
                  event.button !== 0
                )
                  return;
                event.preventDefault();
                void openOriginal(
                  ownedTeamThreadRef(session) ??
                    ((signal) => readOwnedTeamThreadRef(session.id, signal)),
                  {
                    fallback: () =>
                      navigate({ to: "/sessions", search: { ...filters, session: session.id } }),
                  },
                );
              }}
            >
              <SessionRowContent
                avatar={
                  session.source === "panther" ? (
                    <span
                      aria-hidden
                      className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                    >
                      <NotebookTextIcon className="size-4.5" />
                    </span>
                  ) : (
                    <SessionAvatar
                      name={name}
                      mine={session.mine}
                      photo={people?.get(session.owner.toLowerCase())?.photo}
                    />
                  )
                }
                title={sessionTitle(session)}
                following={session.following}
                status={
                  session.source === "thread" ? <SessionStatus session={session} compact /> : null
                }
              >
                <SessionPerson email={session.owner} name={session.mine ? "You" : name} />
                <span className="hidden shrink-0 @sm/entry:inline">
                  <span aria-hidden>· </span>
                  {entryCount(session)}
                </span>
                {session.offeredTo ? (
                  <span className="flex max-w-1/2 shrink-0 items-center gap-1 font-medium text-info-foreground">
                    <ArrowRightLeftIcon className="size-4 shrink-0" />
                    {canAcceptHandover(session, data.viewer) ? (
                      <span className="truncate">
                        <span className="hidden @sm/entry:inline">Offered </span>to you
                      </span>
                    ) : (
                      <SessionPerson
                        email={session.offeredTo}
                        name={`Offered to ${sessionName(session.offeredTo, people)}`}
                      />
                    )}
                  </span>
                ) : null}
              </SessionRowContent>
            </PantherLink>
          </SessionRow>
        );
      })}
    </ul>
  );
}
