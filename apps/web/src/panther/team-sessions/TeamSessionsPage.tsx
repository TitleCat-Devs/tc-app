import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArrowRightLeftIcon,
  BookmarkIcon,
  ChevronDownIcon,
  SearchIcon,
  UsersRoundIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../../components/ui/empty";
import { Input } from "../../components/ui/input";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../../components/ui/menu";
import { Toggle, ToggleGroup } from "../../components/ui/toggle-group";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { PantherPage, RefreshButton, TitlecatQueryView } from "../PantherPage";
import {
  PantherLink,
  usePantherLocation,
  usePantherNavigate,
  usePantherPanelHost,
} from "../panel/pantherRouter";
import { sessionRef, useMySessions } from "../links/itemSessionsStore";
import { MyThreads, useMyThreads } from "./MyThreads";
import { ShareCheckpoint } from "./CheckpointEditor";
import { SessionDetail } from "./SessionDetail";
import {
  SessionOwner,
  SessionPager,
  SessionStatus,
  SessionTime,
  SIGN_IN_REASON,
  useSessionPages,
  type SessionPages,
} from "./SessionParts";
import {
  archiveTools,
  canAcceptHandover,
  parseSessionFilters,
  sessionSearch,
  sessionTitle,
  sessionViews,
  type SessionFilters,
  type SessionSource,
  type SessionView,
} from "./teamSessions";
import { listTeamSessions, MAX_QUERY, type SessionSearchResult } from "./teamSessionsApi";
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
  const [query, setQuery] = useState(search);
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
  const views: ReadonlyArray<SessionView> = archive
    ? ["all", "following", "mine"]
    : ["all", "live", "following", "mine", "handovers"];
  const filtered =
    !!search ||
    !!filters.owner ||
    filters.view !== "all" ||
    (archive && filters.source !== "archive");

  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-3 pt-4 pb-10 @lg/sessions:px-5 @3xl/sessions:pt-6">
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            aria-label="Session source"
            value={[archive ? "archive" : "panther"]}
            onValueChange={([next]) => {
              if (next !== "archive" && next !== "panther") return;
              change({
                source: next,
                owner: "",
                view:
                  filters.view === "following" || filters.view === "mine" ? filters.view : "all",
              });
            }}
          >
            <Toggle value="panther">
              <UsersRoundIcon />
              Panther
            </Toggle>
            <Toggle value="archive">
              <ArchiveIcon />
              Archive
            </Toggle>
          </ToggleGroup>
          <div className="min-w-0 flex-1" />
          {!archive && result.status === "ready" ? (
            <Button
              size="sm"
              render={<PantherLink to="/sessions" search={{ ...filters, share: "handover" }} />}
            >
              <ArrowRightLeftIcon /> New handover
            </Button>
          ) : null}
          {canShare ? (
            <Button
              size="sm"
              variant="outline"
              render={<PantherLink to="/sessions" search={{ ...filters, share: "1" }} />}
            >
              Share checkpoint
            </Button>
          ) : null}
          <RefreshButton onClick={refresh} />
        </div>
        <p className="text-muted-foreground text-xs leading-relaxed">
          {archive
            ? "Read-only transcripts from the existing archive. Tool calls are excluded."
            : "New threads are visible to TitleCat teammates. Choose Make private or type [private] in a message to hide a thread."}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <form
            role="search"
            className="flex min-w-0 flex-auto basis-48 items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (search === query.trim()) refresh();
              else change({ q: query.trim() });
            }}
          >
            <Input
              nativeInput
              size="sm"
              type="search"
              aria-label="Search sessions"
              placeholder={archive ? "Search the archive" : "Search threads and checkpoints"}
              autoComplete="off"
              maxLength={MAX_QUERY}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            {query || search ? (
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label="Clear search"
                onClick={() => {
                  setQuery("");
                  if (search) change({ q: "" });
                }}
              >
                <XIcon />
              </Button>
            ) : null}
            <Button type="submit" variant="outline" aria-label="Search" size="icon-sm">
              <SearchIcon />
            </Button>
          </form>
          <Menu>
            <MenuTrigger
              render={<Button size="sm" variant="outline" aria-label="Filter by owner" />}
            >
              <span className="max-w-36 truncate">
                {filters.view === "mine" ? "You" : filters.owner || "All owners"}
              </span>
              <ChevronDownIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuRadioGroup
                value={
                  filters.view === "mine" && result.status === "ready"
                    ? result.data.viewer
                    : filters.owner
                }
                onValueChange={(owner: string) =>
                  change({
                    owner,
                    view: filters.view === "mine" ? "all" : filters.view,
                  })
                }
              >
                <MenuRadioItem value="" closeOnClick>
                  All owners
                </MenuRadioItem>
                {[...owners].sort().map((owner) => (
                  <MenuRadioItem key={owner} value={owner} closeOnClick>
                    {owner}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
          {filters.source !== "panther" ? (
            <Menu>
              <MenuTrigger
                render={<Button size="sm" variant="outline" aria-label="Filter by tool" />}
              >
                {filters.source === "archive" ? "All tools" : archiveTools[filters.source]}
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuRadioGroup
                  value={filters.source}
                  onValueChange={(source: SessionSource) => change({ source })}
                >
                  <MenuRadioItem value="archive" closeOnClick>
                    All tools
                  </MenuRadioItem>
                  {Object.entries(archiveTools).map(([key, name]) => (
                    <MenuRadioItem key={key} value={key} closeOnClick>
                      {name}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {views.map((view) => (
            <Button
              key={view}
              aria-pressed={filters.view === view}
              size="compact"
              variant={filters.view === view ? "secondary" : "ghost-muted"}
              onClick={() => change({ view, owner: view === "mine" ? "" : filters.owner })}
            >
              {sessionViews[view]}
            </Button>
          ))}
        </div>
        {mine.length ? (
          <section aria-label="Your threads">
            <SessionHeading label="Your threads" total={mine.length} />
            <div className="overflow-hidden rounded-xl border bg-card">
              <MyThreads rows={mine} />
            </div>
          </section>
        ) : null}
        {browseThreads && threads.status !== "signed-out" ? (
          <TitlecatQueryView state={threads} reason={SIGN_IN_REASON}>
            {(data) =>
              conversations.length > 0 || data.nextCursor !== null || threadPages.page > 1 ? (
                <section aria-label="Team conversations">
                  <SessionHeading label="Team conversations" />
                  <div className="overflow-hidden rounded-xl border bg-card">
                    {conversations.length > 0 ? (
                      <SessionRows data={{ ...data, sessions: conversations }} filters={filters} />
                    ) : (
                      <p className="px-3 py-4 text-sm text-muted-foreground">
                        These conversations are already in Your threads.
                      </p>
                    )}
                    <SessionPager
                      pages={threadPages}
                      next={data.nextCursor}
                      label="Conversation pages"
                    />
                  </div>
                </section>
              ) : null
            }
          </TitlecatQueryView>
        ) : null}
        <TitlecatQueryView state={result} reason={SIGN_IN_REASON}>
          {(data) =>
            data.sessions.length === 0 &&
            pages.page === 1 &&
            (hasThreads || (browseThreads && threads.status !== "ready")) ? null : (
              <section>
                {data.sessions.length ? (
                  <SessionHeading
                    label={
                      archive
                        ? "Archived conversations"
                        : filters.view === "handovers"
                          ? "Handover offers"
                          : "Shared checkpoints"
                    }
                    total={data.total}
                  />
                ) : null}
                <div className="overflow-hidden rounded-xl border bg-card">
                  {data.sessions.length > 0 ? (
                    <SessionRows data={data} filters={filters} />
                  ) : (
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
                              : "Start a thread or browse earlier conversations in Archive."}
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
                  )}
                  <SessionPager label="Session pages" pages={pages} next={data.nextCursor} />
                </div>
              </section>
            )
          }
        </TitlecatQueryView>
      </div>
    </div>
  );
}

function SessionHeading({ label, total }: { readonly label: string; readonly total?: number }) {
  return (
    <h2 className="mb-1.5 flex items-center gap-2 text-sm font-medium">
      {label}
      {total !== undefined ? (
        <span className="text-muted-foreground text-xs tabular-nums">{total.toLocaleString()}</span>
      ) : null}
    </h2>
  );
}

function SessionRows({
  data,
  filters,
}: {
  readonly data: SessionSearchResult;
  readonly filters: SessionFilters;
}) {
  return (
    <ul className="divide-y">
      {data.sessions.map((session) => {
        const name =
          session.source === "thread"
            ? session.messageCount === 1
              ? "message"
              : "messages"
            : session.source === "archive"
              ? session.messageCount === 1
                ? "indexed entry"
                : "indexed entries"
              : session.messageCount === 1
                ? "checkpoint"
                : "checkpoints";
        return (
          <li key={session.id}>
            <PantherLink
              to="/sessions"
              search={{ ...filters, session: session.id }}
              className="flex items-start gap-3 px-3 py-3 hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @lg/sessions:px-4"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  {session.following ? (
                    <BookmarkIcon
                      aria-label="Following"
                      className="size-3.5 shrink-0 fill-current text-muted-foreground"
                    />
                  ) : null}
                  <span className="line-clamp-2 text-sm font-medium wrap-anywhere" dir="auto">
                    {sessionTitle(session)}
                  </span>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
                  <SessionOwner session={session} />
                  <span>
                    {session.messageCount.toLocaleString()} {name}
                  </span>
                  {canAcceptHandover(session, data.viewer) ? (
                    <Badge variant="info">
                      <ArrowRightLeftIcon /> Offered to you
                    </Badge>
                  ) : session.offeredTo ? (
                    <span className="truncate">Offered to {session.offeredTo}</span>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5 text-muted-foreground text-xs">
                <SessionStatus session={session} />
                <SessionTime value={session.updatedAt} />
              </div>
            </PantherLink>
          </li>
        );
      })}
    </ul>
  );
}
